import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { authRequired } from './auth.js';
import { pool } from './db.js';
import { claimIdempotency, completeIdempotency, IdempotencyConflict } from './idempotency.js';

const createInput = z.object({
  ownerId: z.string().uuid(),
  originSiteId: z.string().uuid(),
  destinationSiteId: z.string().uuid(),
  stops: z.array(z.string().uuid()).max(20).default([]),
  lines: z.array(z.object({ skuId: z.string().uuid(), expectedQty: z.number().int().positive().max(2147483647) })).min(1).max(100),
}).refine((input) => input.originSiteId !== input.destinationSiteId, { message: 'Origin and destination must differ.' })
  .refine((input) => new Set(input.stops).size === input.stops.length && input.stops.every((stop) => stop !== input.originSiteId && stop !== input.destinationSiteId), { message: 'Route stops must be unique and between the origin and destination.' })
  .refine((input) => new Set(input.lines.map((line) => line.skuId)).size === input.lines.length, { message: 'Each SKU can appear only once per shipment.' });

class ShipmentError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const shipmentQuery = `
  SELECT sh.id, sh.owner_id, o.name AS owner, sh.origin_site_id, origin.name AS origin,
         sh.destination_site_id, destination.name AS destination, sh.state, sh.created_at,
         COALESCE(json_agg(json_build_object('id', sl.id, 'skuId', sl.sku_id, 'skuCode', sku.code,
           'skuName', sku.name, 'expectedQty', sl.expected_qty)) FILTER (WHERE sl.id IS NOT NULL), '[]') AS lines,
         COALESCE((SELECT json_agg(json_build_object('sequence', route_stop.sequence, 'siteId', route_stop.site_id, 'site', route_site.name) ORDER BY route_stop.sequence)
           FROM shipment_route_stops route_stop JOIN sites route_site ON route_site.id = route_stop.site_id
           WHERE route_stop.shipment_id = sh.id), '[]') AS stops
  FROM shipments sh JOIN owners o ON o.id = sh.owner_id
  JOIN sites origin ON origin.id = sh.origin_site_id
  JOIN sites destination ON destination.id = sh.destination_site_id
  LEFT JOIN shipment_lines sl ON sl.shipment_id = sh.id
  LEFT JOIN skus sku ON sku.id = sl.sku_id
`;

const listShipments: RequestHandler = async (_req, res) => {
  const { rows } = await pool.query(`${shipmentQuery} GROUP BY sh.id, o.name, origin.name, destination.name ORDER BY sh.created_at DESC LIMIT 100`);
  res.json({ data: rows });
};

const getShipment: RequestHandler = async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Shipment id must be a UUID.' } });
  const { rows } = await pool.query(`${shipmentQuery} WHERE sh.id = $1 GROUP BY sh.id, o.name, origin.name, destination.name`, [id.data]);
  if (!rows[0]) return res.status(404).json({ error: { code: 'SHIPMENT_NOT_FOUND', message: 'Shipment not found.' } });
  res.json({ data: rows[0] });
};

const createShipment: RequestHandler = async (req, res) => {
  const parsed = createInput.safeParse(req.body);
  const key = req.header('idempotency-key');
  if (!parsed.success || !key || key.length > 128) return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Provide a valid shipment and Idempotency-Key header.' } });
  const user = res.locals.user as { id: string; role: string };
  if (!['admin', 'operator'].includes(user.role)) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'You cannot create shipments.' } });
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;
    const claim = await claimIdempotency(client, user.id, 'shipment.create', key, parsed.data);
    if (claim.response !== null) {
      await client.query('COMMIT');
      inTransaction = false;
      return res.json({ data: claim.response, replayed: true });
    }
    const siteIds = [parsed.data.originSiteId, ...parsed.data.stops, parsed.data.destinationSiteId];
    const sites = await client.query('SELECT id FROM sites WHERE id = ANY($1::uuid[])', [siteIds]);
    if (sites.rowCount !== siteIds.length) throw new ShipmentError(404, 'SITE_NOT_FOUND', 'A route site does not exist.');
    const skuRows = await client.query('SELECT id FROM skus WHERE owner_id = $1 AND id = ANY($2::uuid[])', [parsed.data.ownerId, parsed.data.lines.map((line) => line.skuId)]);
    if (skuRows.rowCount !== parsed.data.lines.length) throw new ShipmentError(400, 'INVALID_SKU', 'Every SKU must belong to the shipment owner.');
    const owner = await client.query('SELECT 1 FROM owners WHERE id = $1', [parsed.data.ownerId]);
    if (!owner.rowCount) throw new ShipmentError(404, 'OWNER_NOT_FOUND', 'Shipment owner not found.');

    const shipment = await client.query(`INSERT INTO shipments(owner_id, origin_site_id, destination_site_id, created_by) VALUES ($1, $2, $3, $4) RETURNING id, state, created_at`, [parsed.data.ownerId, parsed.data.originSiteId, parsed.data.destinationSiteId, user.id]);
    for (const [index, siteId] of parsed.data.stops.entries()) {
      await client.query('INSERT INTO shipment_route_stops(shipment_id, sequence, site_id) VALUES ($1, $2, $3)', [shipment.rows[0].id, index + 1, siteId]);
    }
    for (const line of [...parsed.data.lines].sort((a, b) => a.skuId.localeCompare(b.skuId))) {
      await client.query('INSERT INTO shipment_lines(shipment_id, owner_id, sku_id, expected_qty) VALUES ($1, $2, $3, $4)', [shipment.rows[0].id, parsed.data.ownerId, line.skuId, line.expectedQty]);
    }
    const result = { id: shipment.rows[0].id, state: shipment.rows[0].state, createdAt: shipment.rows[0].created_at };
    await client.query(`INSERT INTO audit_events(actor_id, entity, entity_id, action, metadata) VALUES ($1, 'shipment', $2, 'CREATED', $3)`, [user.id, result.id, JSON.stringify({ lineCount: parsed.data.lines.length, stopCount: parsed.data.stops.length })]);
    await completeIdempotency(client, user.id, 'shipment.create', key, claim.fingerprint, result);
    await client.query('COMMIT');
    inTransaction = false;
    res.status(201).json({ data: result, replayed: false });
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    if (error instanceof IdempotencyConflict) return res.status(409).json({ error: { code: 'IDEMPOTENCY_KEY_REUSED', message: error.message } });
    if (error instanceof ShipmentError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    console.error('Shipment creation failed', error);
    res.status(500).json({ error: { code: 'SHIPMENT_CREATE_FAILED', message: 'The shipment could not be created.' } });
  } finally {
    client.release();
  }
};

const reserveShipment: RequestHandler = async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const key = req.header('idempotency-key');
  if (!id.success || !key || key.length > 128) return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Provide a valid shipment id and Idempotency-Key header.' } });
  const user = res.locals.user as { id: string; role: string };
  if (!['admin', 'operator'].includes(user.role)) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'You cannot reserve shipment stock.' } });
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;
    const claim = await claimIdempotency(client, user.id, 'shipment.reserve', key, { shipmentId: id.data });
    if (claim.response !== null) {
      await client.query('COMMIT');
      inTransaction = false;
      return res.json({ data: claim.response, replayed: true });
    }
    const shipment = await client.query('SELECT id, owner_id, origin_site_id, state FROM shipments WHERE id = $1 FOR UPDATE', [id.data]);
    if (!shipment.rows[0]) throw new ShipmentError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found.');
    if (shipment.rows[0].state !== 'PLANNED') throw new ShipmentError(409, 'INVALID_SHIPMENT_STATE', 'Only a planned shipment can reserve stock.');
    const lines = await client.query('SELECT id, sku_id, expected_qty FROM shipment_lines WHERE shipment_id = $1 ORDER BY sku_id', [id.data]);
    const places = await client.query(`SELECT id FROM locations WHERE site_id = $1 AND kind = 'WAREHOUSE' ORDER BY id`, [shipment.rows[0].origin_site_id]);
    if (!places.rowCount) throw new ShipmentError(409, 'NO_ORIGIN_LOCATION', 'The origin site has no warehouse locations.');

    const balances = lines.rows.flatMap((line) => places.rows.map((place) => ({ line, locationId: place.id, key: `${line.sku_id}:${place.id}:SELLABLE` })))
      .sort((a, b) => a.key.localeCompare(b.key));
    for (const balance of balances) {
      await client.query(`INSERT INTO inventory_balances(owner_id, sku_id, location_id, status, on_hand) VALUES ($1, $2, $3, 'SELLABLE', 0) ON CONFLICT DO NOTHING`, [shipment.rows[0].owner_id, balance.line.sku_id, balance.locationId]);
    }
    const available = new Map<string, number>();
    for (const balance of balances) {
      const locked = await client.query(`SELECT on_hand, reserved FROM inventory_balances WHERE owner_id = $1 AND sku_id = $2 AND location_id = $3 AND status = 'SELLABLE' FOR UPDATE`, [shipment.rows[0].owner_id, balance.line.sku_id, balance.locationId]);
      const row = locked.rows[0] as { on_hand: number; reserved: number };
      available.set(balance.key, row.on_hand - row.reserved);
    }

    const allocations: { line: typeof lines.rows[number]; locationId: string; quantity: number }[] = [];
    for (const line of lines.rows) {
      let remaining = line.expected_qty as number;
      for (const place of places.rows) {
        const balanceKey = `${line.sku_id}:${place.id}:SELLABLE`;
        const qty = Math.min(remaining, available.get(balanceKey) ?? 0);
        if (qty > 0) allocations.push({ line, locationId: place.id, quantity: qty });
        remaining -= qty;
        if (remaining === 0) break;
      }
      if (remaining > 0) throw new ShipmentError(409, 'INSUFFICIENT_STOCK', `Not enough sellable stock for SKU ${line.sku_id}.`);
    }
    for (const allocation of allocations) {
      await client.query(`UPDATE inventory_balances SET reserved = reserved + $1 WHERE owner_id = $2 AND sku_id = $3 AND location_id = $4 AND status = 'SELLABLE'`, [allocation.quantity, shipment.rows[0].owner_id, allocation.line.sku_id, allocation.locationId]);
      await client.query(`INSERT INTO reservations(shipment_line_id, owner_id, sku_id, location_id, status, quantity) VALUES ($1, $2, $3, $4, 'SELLABLE', $5)`, [allocation.line.id, shipment.rows[0].owner_id, allocation.line.sku_id, allocation.locationId, allocation.quantity]);
    }
    await client.query(`UPDATE shipments SET state = 'ALLOCATED' WHERE id = $1`, [id.data]);
    await client.query(`INSERT INTO audit_events(actor_id, entity, entity_id, action) VALUES ($1, 'shipment', $2, 'ALLOCATED')`, [user.id, id.data]);
    const result = { shipmentId: id.data, state: 'ALLOCATED', reservations: allocations.map((item) => ({ shipmentLineId: item.line.id, locationId: item.locationId, quantity: item.quantity })) };
    await completeIdempotency(client, user.id, 'shipment.reserve', key, claim.fingerprint, result);
    await client.query('COMMIT');
    inTransaction = false;
    res.status(200).json({ data: result, replayed: false });
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    if (error instanceof IdempotencyConflict) return res.status(409).json({ error: { code: 'IDEMPOTENCY_KEY_REUSED', message: error.message } });
    if (error instanceof ShipmentError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    console.error('Shipment reservation failed', error);
    res.status(500).json({ error: { code: 'SHIPMENT_RESERVE_FAILED', message: 'Stock could not be reserved.' } });
  } finally {
    client.release();
  }
};

const cancelShipment: RequestHandler = async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const key = req.header('idempotency-key');
  if (!id.success || !key || key.length > 128) return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Provide a valid shipment id and Idempotency-Key header.' } });
  const user = res.locals.user as { id: string; role: string };
  if (!['admin', 'operator'].includes(user.role)) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'You cannot cancel shipments.' } });
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;
    const claim = await claimIdempotency(client, user.id, 'shipment.cancel', key, { shipmentId: id.data });
    if (claim.response !== null) {
      await client.query('COMMIT');
      inTransaction = false;
      return res.json({ data: claim.response, replayed: true });
    }
    const shipment = await client.query('SELECT id, state FROM shipments WHERE id = $1 FOR UPDATE', [id.data]);
    if (!shipment.rows[0]) throw new ShipmentError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found.');
    if (!['PLANNED', 'ALLOCATED'].includes(shipment.rows[0].state)) throw new ShipmentError(409, 'INVALID_SHIPMENT_STATE', 'A dispatched shipment cannot be canceled.');
    const reservations = await client.query(`SELECT id, owner_id, sku_id, location_id, status, quantity FROM reservations WHERE shipment_line_id IN (SELECT id FROM shipment_lines WHERE shipment_id = $1) AND state = 'ACTIVE' ORDER BY owner_id, sku_id, location_id, status FOR UPDATE`, [id.data]);
    for (const reservation of reservations.rows) {
      const balance = await client.query(`SELECT reserved FROM inventory_balances WHERE owner_id = $1 AND sku_id = $2 AND location_id = $3 AND status = $4 FOR UPDATE`, [reservation.owner_id, reservation.sku_id, reservation.location_id, reservation.status]);
      if (!balance.rows[0] || balance.rows[0].reserved < reservation.quantity) throw new ShipmentError(409, 'RESERVATION_PROJECTION_MISMATCH', 'Reservation totals do not match inventory balances.');
      await client.query(`UPDATE inventory_balances SET reserved = reserved - $1 WHERE owner_id = $2 AND sku_id = $3 AND location_id = $4 AND status = $5`, [reservation.quantity, reservation.owner_id, reservation.sku_id, reservation.location_id, reservation.status]);
      await client.query(`UPDATE reservations SET state = 'RELEASED' WHERE id = $1`, [reservation.id]);
    }
    await client.query(`UPDATE shipments SET state = 'CANCELED' WHERE id = $1`, [id.data]);
    await client.query(`INSERT INTO audit_events(actor_id, entity, entity_id, action) VALUES ($1, 'shipment', $2, 'CANCELED')`, [user.id, id.data]);
    const result = { shipmentId: id.data, state: 'CANCELED', releasedReservations: reservations.rowCount };
    await completeIdempotency(client, user.id, 'shipment.cancel', key, claim.fingerprint, result);
    await client.query('COMMIT');
    inTransaction = false;
    res.json({ data: result, replayed: false });
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    if (error instanceof IdempotencyConflict) return res.status(409).json({ error: { code: 'IDEMPOTENCY_KEY_REUSED', message: error.message } });
    if (error instanceof ShipmentError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    console.error('Shipment cancellation failed', error);
    res.status(500).json({ error: { code: 'SHIPMENT_CANCEL_FAILED', message: 'The shipment could not be canceled.' } });
  } finally {
    client.release();
  }
};

export const shipmentRouter = Router();
shipmentRouter.get('/', authRequired, listShipments);
shipmentRouter.post('/', authRequired, createShipment);
shipmentRouter.get('/:id', authRequired, getShipment);
shipmentRouter.post('/:id/reserve', authRequired, reserveShipment);
shipmentRouter.post('/:id/cancel', authRequired, cancelShipment);
