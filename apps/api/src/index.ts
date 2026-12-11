import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { authRouter } from './auth.js';
import { pool, port } from './db.js';
import { inventoryRouter } from './inventory.js';
import { shipmentRouter } from './shipments.js';
import { tripRouter } from './trips.js';

const app = express();
app.use(helmet());
app.use(express.json());
app.use(cors({ origin: ['http://localhost:5173', 'http://127.0.0.1:5173'] }));
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/inventory', inventoryRouter);
app.use('/api/v1/shipments', shipmentRouter);
app.use('/api/v1/trips', tripRouter);

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'error', database: 'unavailable' });
  }
});

app.get('/api/v1/inventory/balances', async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT b.owner_id, o.name AS owner, s.id AS sku_id, s.code AS sku_code,
             s.name AS sku_name, s.unit, si.id AS site_id, si.name AS site,
             l.id AS location_id, l.name AS location_name,
             b.status, b.on_hand, b.reserved, b.on_hand - b.reserved AS available
      FROM inventory_balances b
      JOIN owners o ON o.id = b.owner_id
      JOIN skus s ON s.id = b.sku_id AND s.owner_id = b.owner_id
      JOIN locations l ON l.id = b.location_id AND l.kind = 'WAREHOUSE'
      JOIN sites si ON si.id = l.site_id
      ORDER BY si.name, s.code, b.status
    `);
    res.json({ data: rows });
  } catch {
    res.status(503).json({ error: { code: 'DATABASE_UNAVAILABLE', message: 'Inventory is temporarily unavailable.' } });
  }
});

app.get('/api/v1/inventory/locations', async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT l.id, l.kind, l.name, l.site_id, s.name AS site
      FROM locations l LEFT JOIN sites s ON s.id = l.site_id
      ORDER BY l.kind, s.name NULLS FIRST, l.name
    `);
    res.json({ data: rows });
  } catch {
    res.status(503).json({ error: { code: 'DATABASE_UNAVAILABLE', message: 'Locations are temporarily unavailable.' } });
  }
});

const server = app.listen(port, () => console.log(`DockFlow API listening on ${port}`));
const shutdown = () => server.close(() => void pool.end());
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
