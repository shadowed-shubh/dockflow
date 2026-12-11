import bcrypt from 'bcryptjs';
import { pool, seedAdmin } from './db.js';

const client = await pool.connect();
try {
  await client.query('BEGIN');
  const passwordHash = await bcrypt.hash(seedAdmin.password, 12);
  await client.query(`INSERT INTO users(email, password_hash, role) VALUES ($1, $2, 'admin') ON CONFLICT(email) DO NOTHING`, [seedAdmin.email, passwordHash]);
  const owner = await client.query(`INSERT INTO owners(name) VALUES ('Northstar Components') ON CONFLICT(name) DO UPDATE SET name = EXCLUDED.name RETURNING id`);
  const ownerId = owner.rows[0].id as string;
  const sites = [
    ['Chakan Warehouse', 'Chakan', 18.7606, 73.8636],
    ['Ranjangaon Warehouse', 'Ranjangaon', 18.7650, 74.2557],
    ['Bhiwandi Warehouse', 'Bhiwandi', 19.3002, 73.0588],
  ] as const;
  for (const [name, city, latitude, longitude] of sites) {
    await client.query(`INSERT INTO sites(name, city, latitude, longitude) VALUES ($1, $2, $3, $4) ON CONFLICT(name) DO NOTHING`, [name, city, latitude, longitude]);
  }
  const skus = [
    ['BRK-001', 'Brake Pad Set', '890100000001', 'set'],
    ['FLT-002', 'Oil Filter', '890100000002', 'each'],
    ['CLT-003', 'Clutch Plate', '890100000003', 'each'],
  ] as const;
  for (const [code, name, barcode, unit] of skus) {
    await client.query(`INSERT INTO skus(owner_id, code, name, barcode, unit) VALUES ($1, $2, $3, $4, $5) ON CONFLICT(owner_id, code) DO NOTHING`, [ownerId, code, name, barcode, unit]);
  }
  for (const registration of ['MH-12-DF-001', 'MH-14-DF-002', 'MH-04-DF-003']) {
    await client.query('INSERT INTO trucks(registration) VALUES ($1) ON CONFLICT(registration) DO NOTHING', [registration]);
  }
  for (const name of ['Aarav Deshmukh', 'Mira Kulkarni', 'Kabir Patil']) {
    await client.query('INSERT INTO drivers(name) VALUES ($1) ON CONFLICT(name) DO NOTHING', [name]);
  }
  const external = await client.query(`INSERT INTO locations(kind, name) VALUES ('EXTERNAL', 'Opening Stock') ON CONFLICT (name) WHERE site_id IS NULL DO NOTHING RETURNING id`);
  const externalId = external.rows[0]?.id ?? (await client.query(`SELECT id FROM locations WHERE kind = 'EXTERNAL' AND name = 'Opening Stock'`)).rows[0].id;
  const siteRows = (await client.query(`SELECT id, name, city FROM sites ORDER BY name`)).rows as { id: string; name: string; city: string }[];
  const skuRows = (await client.query(`SELECT id, code FROM skus WHERE owner_id = $1 ORDER BY code`, [ownerId])).rows as { id: string; code: string }[];
  const quantities: Record<string, Record<string, number>> = {
    'BRK-001': { Chakan: 240, Ranjangaon: 120, Bhiwandi: 80 },
    'FLT-002': { Chakan: 500, Ranjangaon: 260, Bhiwandi: 180 },
    'CLT-003': { Chakan: 60, Ranjangaon: 30, Bhiwandi: 20 },
  };
  for (const site of siteRows) {
    const location = await client.query(`INSERT INTO locations(kind, site_id, name) VALUES ('WAREHOUSE', $1, 'Main') ON CONFLICT(site_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [site.id]);
    for (const sku of skuRows) {
      const qty = quantities[sku.code]?.[site.city] ?? 0;
      const prior = await client.query(`SELECT 1 FROM inventory_balances WHERE owner_id = $1 AND sku_id = $2 AND location_id = $3 AND status = 'SELLABLE'`, [ownerId, sku.id, location.rows[0].id]);
      if (prior.rowCount) continue;
      await client.query(`INSERT INTO inventory_balances(owner_id, sku_id, location_id, status, on_hand) VALUES ($1, $2, $3, 'SELLABLE', $4)`, [ownerId, sku.id, location.rows[0].id, qty]);
      await client.query(`INSERT INTO inventory_transfers(owner_id, sku_id, from_location_id, to_location_id, from_status, to_status, quantity, reason) VALUES ($1, $2, $3, $4, 'SELLABLE', 'SELLABLE', $5, 'OPENING_STOCK')`, [ownerId, sku.id, externalId, location.rows[0].id, qty]);
    }
  }
  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
