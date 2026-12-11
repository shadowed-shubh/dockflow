import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

export class IdempotencyConflict extends Error {}

export async function claimIdempotency(client: PoolClient, actorId: string, operation: string, key: string, input: unknown) {
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const claim = await client.query(`
    INSERT INTO idempotency_keys(actor_id, operation, key, fingerprint, response)
    VALUES ($1, $2, $3, $4, '{}'::jsonb) ON CONFLICT DO NOTHING RETURNING key
  `, [actorId, operation, key, fingerprint]);
  if (claim.rowCount) return { fingerprint, response: null };
  const prior = await client.query('SELECT fingerprint, response FROM idempotency_keys WHERE actor_id = $1 AND operation = $2 AND key = $3 FOR UPDATE', [actorId, operation, key]);
  if (prior.rows[0].fingerprint !== fingerprint) throw new IdempotencyConflict('This idempotency key was already used for a different request.');
  return { fingerprint, response: prior.rows[0].response };
}

export async function completeIdempotency(client: PoolClient, actorId: string, operation: string, key: string, fingerprint: string, response: unknown) {
  await client.query('UPDATE idempotency_keys SET response = $4::jsonb WHERE actor_id = $1 AND operation = $2 AND key = $3 AND fingerprint = $5', [actorId, operation, key, JSON.stringify(response), fingerprint]);
}
