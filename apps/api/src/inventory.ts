import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { authRequired } from './auth.js';
import { pool } from './db.js';
import { claimIdempotency, completeIdempotency, IdempotencyConflict } from './idempotency.js';

const transferInput = z.object({
  ownerId: z.string().uuid(),
  skuId: z.string().uuid(),
  fromLocationId: z.string().uuid(),
  toLocationId: z.string().uuid(),
  fromStatus: z.enum(['SELLABLE', 'QUARANTINED', 'DAMAGED', 'EXPIRED']),
  toStatus: z.enum(['SELLABLE', 'QUARANTINED', 'DAMAGED', 'EXPIRED']),
  quantity: z.number().int().positive().max(2147483647),
  reason: z.string().trim().min(3).max(100),
}).refine((value) => value.fromLocationId !== value.toLocationId || value.fromStatus !== value.toStatus, {
  message: 'Source and destination stock identities must differ.',
});

class CommandError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const postTransfer: RequestHandler = async (req, res) => {
  const parsed = transferInput.safeParse(req.body);
  const key = req.header('idempotency-key');
  if (!parsed.success || !key || key.length > 128) {
    return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Provide valid transfer details and an Idempotency-Key header.' } });
  }

  const user = res.locals.user as { id: string; role: string };
  if (!['admin', 'operator'].includes(user.role)) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'You cannot post inventory transfers.' } });
  const input = parsed.data;
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;

    const claim = await claimIdempotency(client, user.id, 'inventory.transfer', key, input);
    if (claim.response !== null) {
      await client.query('COMMIT');
      inTransaction = false;
      return res.json({ data: claim.response, replayed: true });
    }

    const locations = await client.query('SELECT id, kind FROM locations WHERE id = ANY($1::uuid[])', [[input.fromLocationId, input.toLocationId]]);
    const from = locations.rows.find((location) => location.id === input.fromLocationId);
    const to = locations.rows.find((location) => location.id === input.toLocationId);
    if (!from || !to) throw new CommandError(404, 'LOCATION_NOT_FOUND', 'A transfer location does not exist.');
    const sku = await client.query('SELECT 1 FROM skus WHERE id = $1 AND owner_id = $2', [input.skuId, input.ownerId]);
    if (!sku.rowCount) throw new CommandError(404, 'SKU_NOT_FOUND', 'The owner or SKU does not exist.');
    if (from.kind === 'EXTERNAL' && to.kind === 'EXTERNAL') throw new CommandError(400, 'INVALID_TRANSFER', 'A transfer must involve managed warehouse stock.');
    if (from.kind !== 'EXTERNAL' && to.kind !== 'EXTERNAL' && from.id === to.id && input.fromStatus === input.toStatus) {
      throw new CommandError(400, 'INVALID_TRANSFER', 'Source and destination stock identities must differ.');
    }

    const affected = [
      ...(from.kind === 'WAREHOUSE' ? [{ locationId: from.id, status: input.fromStatus, side: 'from' as const }] : []),
      ...(to.kind === 'WAREHOUSE' ? [{ locationId: to.id, status: input.toStatus, side: 'to' as const }] : []),
    ].sort((a, b) => `${a.locationId}:${a.status}`.localeCompare(`${b.locationId}:${b.status}`));
    for (const balance of affected) {
      await client.query(`INSERT INTO inventory_balances(owner_id, sku_id, location_id, status, on_hand) VALUES ($1, $2, $3, $4, 0) ON CONFLICT DO NOTHING`, [input.ownerId, input.skuId, balance.locationId, balance.status]);
    }
    const locked = new Map<string, { on_hand: number; reserved: number }>();
    for (const balance of affected) {
      const result = await client.query(`SELECT on_hand, reserved FROM inventory_balances WHERE owner_id = $1 AND sku_id = $2 AND location_id = $3 AND status = $4 FOR UPDATE`, [input.ownerId, input.skuId, balance.locationId, balance.status]);
      if (!result.rows[0]) throw new CommandError(404, 'SKU_NOT_FOUND', 'The owner or SKU does not exist.');
      locked.set(`${balance.locationId}:${balance.status}`, result.rows[0]);
    }

    if (from.kind === 'WAREHOUSE') {
      const source = locked.get(`${from.id}:${input.fromStatus}`)!;
      if (source.on_hand - source.reserved < input.quantity) throw new CommandError(409, 'INSUFFICIENT_STOCK', 'Available stock is too low for this transfer.');
      await client.query(`UPDATE inventory_balances SET on_hand = on_hand - $1 WHERE owner_id = $2 AND sku_id = $3 AND location_id = $4 AND status = $5`, [input.quantity, input.ownerId, input.skuId, from.id, input.fromStatus]);
    }
    if (to.kind === 'WAREHOUSE') {
      await client.query(`UPDATE inventory_balances SET on_hand = on_hand + $1 WHERE owner_id = $2 AND sku_id = $3 AND location_id = $4 AND status = $5`, [input.quantity, input.ownerId, input.skuId, to.id, input.toStatus]);
    }

    const transfer = await client.query(`
      INSERT INTO inventory_transfers(owner_id, sku_id, from_location_id, to_location_id, from_status, to_status, quantity, reason, actor_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, created_at
    `, [input.ownerId, input.skuId, from.id, to.id, input.fromStatus, input.toStatus, input.quantity, input.reason, user.id]);
    const data = { id: transfer.rows[0].id, ...input, createdAt: transfer.rows[0].created_at };
    await client.query(`INSERT INTO audit_events(actor_id, entity, entity_id, action, metadata) VALUES ($1, 'inventory_transfer', $2, 'POSTED', $3)`, [user.id, data.id, JSON.stringify({ quantity: input.quantity, reason: input.reason })]);
    await completeIdempotency(client, user.id, 'inventory.transfer', key, claim.fingerprint, data);
    await client.query('COMMIT');
    inTransaction = false;
    res.status(201).json({ data, replayed: false });
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    if (error instanceof IdempotencyConflict) return res.status(409).json({ error: { code: 'IDEMPOTENCY_KEY_REUSED', message: error.message } });
    if (error instanceof CommandError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    console.error('Inventory transfer failed', error);
    res.status(500).json({ error: { code: 'TRANSFER_FAILED', message: 'The transfer could not be posted.' } });
  } finally {
    client.release();
  }
};

export const inventoryRouter = Router();
inventoryRouter.post('/transfers', authRequired, postTransfer);
