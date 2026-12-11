import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { authRequired } from './auth.js';
import { pool } from './db.js';
import { claimIdempotency, completeIdempotency, IdempotencyConflict } from './idempotency.js';

class TripError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const tripQuery = `
  SELECT t.id, t.state, t.created_at, t.started_at, truck.id AS truck_id, truck.registration,
         driver.id AS driver_id, driver.name AS driver, ts.shipment_id, sh.state AS shipment_state,
         COALESCE(json_agg(json_build_object('id', stop.id, 'sequence', stop.sequence, 'siteId', stop.site_id,
           'site', site.name, 'arrivedAt', stop.arrived_at, 'departedAt', stop.departed_at))
           FILTER (WHERE stop.id IS NOT NULL), '[]') AS stops
  FROM trips t JOIN trucks truck ON truck.id = t.truck_id JOIN drivers driver ON driver.id = t.driver_id
  JOIN trip_shipments ts ON ts.trip_id = t.id JOIN shipments sh ON sh.id = ts.shipment_id
  LEFT JOIN trip_stops stop ON stop.trip_id = t.id LEFT JOIN sites site ON site.id = stop.site_id
`;

const listTrips: RequestHandler = async (_req, res) => {
  const { rows } = await pool.query(`${tripQuery} GROUP BY t.id, truck.id, driver.id, ts.shipment_id, sh.state ORDER BY t.created_at DESC LIMIT 100`);
  res.json({ data: rows });
};

const listVehicles: RequestHandler = async (_req, res) => {
  const { rows } = await pool.query('SELECT id, registration FROM trucks WHERE active = true ORDER BY registration');
  res.json({ data: rows });
};

const listDrivers: RequestHandler = async (_req, res) => {
  const { rows } = await pool.query('SELECT id, name FROM drivers WHERE active = true ORDER BY name');
  res.json({ data: rows });
};

const createTrip: RequestHandler = async (req, res) => {
  const input = z.object({ shipmentId: z.string().uuid(), truckId: z.string().uuid(), driverId: z.string().uuid() }).safeParse(req.body);
  const key = req.header('idempotency-key');
  if (!input.success || !key || key.length > 128) return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Choose a shipment, truck, and driver and provide an Idempotency-Key.' } });
  const user = res.locals.user as { id: string; role: string };
  if (!['admin', 'operator'].includes(user.role)) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'You cannot assign trips.' } });
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;
    const claim = await claimIdempotency(client, user.id, 'trip.create', key, input.data);
    if (claim.response !== null) {
      await client.query('COMMIT');
      inTransaction = false;
      return res.json({ data: claim.response, replayed: true });
    }
    const truck = await client.query('SELECT id FROM trucks WHERE id = $1 AND active = true FOR UPDATE', [input.data.truckId]);
    if (!truck.rowCount) throw new TripError(404, 'TRUCK_NOT_FOUND', 'The selected truck is unavailable.');
    const driver = await client.query('SELECT id FROM drivers WHERE id = $1 AND active = true FOR UPDATE', [input.data.driverId]);
    if (!driver.rowCount) throw new TripError(404, 'DRIVER_NOT_FOUND', 'The selected driver is unavailable.');
    const busy = await client.query(`SELECT 1 FROM trips WHERE state IN ('ASSIGNED', 'ACTIVE') AND (truck_id = $1 OR driver_id = $2)`, [input.data.truckId, input.data.driverId]);
    if (busy.rowCount) throw new TripError(409, 'RESOURCE_ALREADY_ASSIGNED', 'The selected truck or driver is already assigned to an active trip.');

    const shipment = await client.query('SELECT id, state, origin_site_id, destination_site_id FROM shipments WHERE id = $1 FOR UPDATE', [input.data.shipmentId]);
    if (!shipment.rows[0]) throw new TripError(404, 'SHIPMENT_NOT_FOUND', 'Shipment not found.');
    if (shipment.rows[0].state !== 'ALLOCATED') throw new TripError(409, 'SHIPMENT_NOT_ALLOCATED', 'Reserve the shipment before assigning a trip.');
    const route = await client.query('SELECT sequence, site_id FROM shipment_route_stops WHERE shipment_id = $1 ORDER BY sequence', [input.data.shipmentId]);
    const trip = await client.query(`INSERT INTO trips(truck_id, driver_id, created_by) VALUES ($1, $2, $3) RETURNING id, state`, [input.data.truckId, input.data.driverId, user.id]);
    await client.query('INSERT INTO trip_shipments(trip_id, shipment_id) VALUES ($1, $2)', [trip.rows[0].id, input.data.shipmentId]);
    const siteIds = [shipment.rows[0].origin_site_id, ...route.rows.map((stop) => stop.site_id), shipment.rows[0].destination_site_id];
    for (const [sequence, siteId] of siteIds.entries()) {
      await client.query('INSERT INTO trip_stops(trip_id, site_id, sequence) VALUES ($1, $2, $3)', [trip.rows[0].id, siteId, sequence + 1]);
    }
    await client.query(`INSERT INTO audit_events(actor_id, entity, entity_id, action, metadata) VALUES ($1, 'trip', $2, 'ASSIGNED', $3)`, [user.id, trip.rows[0].id, JSON.stringify({ shipmentId: input.data.shipmentId, truckId: input.data.truckId, driverId: input.data.driverId, stops: siteIds.length })]);
    const result = { id: trip.rows[0].id, shipmentId: input.data.shipmentId, state: trip.rows[0].state, stopCount: siteIds.length };
    await completeIdempotency(client, user.id, 'trip.create', key, claim.fingerprint, result);
    await client.query('COMMIT');
    inTransaction = false;
    res.status(201).json({ data: result, replayed: false });
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    if (error instanceof IdempotencyConflict) return res.status(409).json({ error: { code: 'IDEMPOTENCY_KEY_REUSED', message: error.message } });
    if (error instanceof TripError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    if ((error as { code?: string }).code === '23505') return res.status(409).json({ error: { code: 'TRIP_ALREADY_ASSIGNED', message: 'The shipment already has a trip, or the truck or driver is already assigned.' } });
    console.error('Trip assignment failed', error);
    res.status(500).json({ error: { code: 'TRIP_CREATE_FAILED', message: 'The trip could not be assigned.' } });
  } finally {
    client.release();
  }
};

const startTrip: RequestHandler = async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const key = req.header('idempotency-key');
  if (!id.success || !key || key.length > 128) return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Provide a valid trip id and Idempotency-Key.' } });
  const user = res.locals.user as { id: string; role: string };
  if (!['admin', 'operator'].includes(user.role)) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'You cannot start trips.' } });
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;
    const claim = await claimIdempotency(client, user.id, 'trip.start', key, { tripId: id.data });
    if (claim.response !== null) {
      await client.query('COMMIT');
      inTransaction = false;
      return res.json({ data: claim.response, replayed: true });
    }
    const trip = await client.query(`SELECT t.id, t.state, shipment.state AS shipment_state FROM trips t JOIN trip_shipments ts ON ts.trip_id = t.id JOIN shipments shipment ON shipment.id = ts.shipment_id WHERE t.id = $1 FOR UPDATE OF t`, [id.data]);
    if (!trip.rows[0]) throw new TripError(404, 'TRIP_NOT_FOUND', 'Trip not found.');
    if (trip.rows[0].state !== 'ASSIGNED') throw new TripError(409, 'INVALID_TRIP_STATE', 'Only an assigned trip can start.');
    if (trip.rows[0].shipment_state !== 'SHIPPED') throw new TripError(409, 'SHIPMENT_NOT_DISPATCHED', 'Dispatch the shipment before starting its trip.');
    await client.query(`UPDATE trips SET state = 'ACTIVE', started_at = now() WHERE id = $1`, [id.data]);
    await client.query(`INSERT INTO audit_events(actor_id, entity, entity_id, action) VALUES ($1, 'trip', $2, 'STARTED')`, [user.id, id.data]);
    const result = { tripId: id.data, state: 'ACTIVE' };
    await completeIdempotency(client, user.id, 'trip.start', key, claim.fingerprint, result);
    await client.query('COMMIT');
    inTransaction = false;
    res.json({ data: result, replayed: false });
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    if (error instanceof IdempotencyConflict) return res.status(409).json({ error: { code: 'IDEMPOTENCY_KEY_REUSED', message: error.message } });
    if (error instanceof TripError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    console.error('Trip start failed', error);
    res.status(500).json({ error: { code: 'TRIP_START_FAILED', message: 'The trip could not be started.' } });
  } finally {
    client.release();
  }
};

const stopEvent = (action: 'arrive' | 'depart'): RequestHandler => async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.stopId);
  const key = req.header('idempotency-key');
  if (!id.success || !key || key.length > 128) return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Provide a valid stop id and Idempotency-Key.' } });
  const user = res.locals.user as { id: string; role: string };
  if (!['admin', 'operator'].includes(user.role)) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'You cannot update trip stops.' } });
  const operation = `trip.stop.${action}`;
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query('BEGIN');
    inTransaction = true;
    const claim = await claimIdempotency(client, user.id, operation, key, { stopId: id.data });
    if (claim.response !== null) {
      await client.query('COMMIT');
      inTransaction = false;
      return res.json({ data: claim.response, replayed: true });
    }
    const ref = await client.query('SELECT trip_id FROM trip_stops WHERE id = $1', [id.data]);
    if (!ref.rows[0]) throw new TripError(404, 'STOP_NOT_FOUND', 'Trip stop not found.');
    const trip = await client.query(`SELECT t.state, shipment.state AS shipment_state FROM trips t JOIN trip_shipments ts ON ts.trip_id = t.id JOIN shipments shipment ON shipment.id = ts.shipment_id WHERE t.id = $1 FOR UPDATE OF t`, [ref.rows[0].trip_id]);
    if (trip.rows[0]?.state !== 'ACTIVE') throw new TripError(409, 'TRIP_NOT_ACTIVE', 'Stops can only be updated on an active trip.');
    if (trip.rows[0].shipment_state !== 'SHIPPED') throw new TripError(409, 'SHIPMENT_NOT_DISPATCHED', 'Dispatch the shipment before recording route progress.');
    const stop = await client.query('SELECT sequence, arrived_at, departed_at FROM trip_stops WHERE id = $1 FOR UPDATE', [id.data]);
    const current = stop.rows[0];
    if (action === 'arrive') {
      if (current.arrived_at) throw new TripError(409, 'STOP_ALREADY_ARRIVED', 'This stop already has an arrival event.');
      if (current.sequence > 1) {
        const previous = await client.query('SELECT departed_at FROM trip_stops WHERE trip_id = $1 AND sequence = $2', [ref.rows[0].trip_id, current.sequence - 1]);
        if (!previous.rows[0]?.departed_at) throw new TripError(409, 'PREVIOUS_STOP_NOT_DEPARTED', 'Depart the previous stop before arriving here.');
      }
      await client.query('UPDATE trip_stops SET arrived_at = now() WHERE id = $1', [id.data]);
    } else {
      if (!current.arrived_at || current.departed_at) throw new TripError(409, 'STOP_NOT_READY_TO_DEPART', 'Record arrival before departure, and do not depart twice.');
      await client.query('UPDATE trip_stops SET departed_at = now() WHERE id = $1', [id.data]);
    }
    const result = { stopId: id.data, event: action === 'arrive' ? 'ARRIVED' : 'DEPARTED' };
    await client.query(`INSERT INTO audit_events(actor_id, entity, entity_id, action) VALUES ($1, 'trip_stop', $2, $3)`, [user.id, id.data, result.event]);
    await completeIdempotency(client, user.id, operation, key, claim.fingerprint, result);
    await client.query('COMMIT');
    inTransaction = false;
    res.json({ data: result, replayed: false });
  } catch (error) {
    if (inTransaction) await client.query('ROLLBACK');
    if (error instanceof IdempotencyConflict) return res.status(409).json({ error: { code: 'IDEMPOTENCY_KEY_REUSED', message: error.message } });
    if (error instanceof TripError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    console.error(`Trip stop ${action} failed`, error);
    res.status(500).json({ error: { code: 'TRIP_STOP_FAILED', message: 'The trip stop could not be updated.' } });
  } finally {
    client.release();
  }
};

export const tripRouter = Router();
tripRouter.get('/vehicles', authRequired, listVehicles);
tripRouter.get('/drivers', authRequired, listDrivers);
tripRouter.get('/', authRequired, listTrips);
tripRouter.post('/', authRequired, createTrip);
tripRouter.post('/:id/start', authRequired, startTrip);
tripRouter.post('/stops/:stopId/arrive', authRequired, stopEvent('arrive'));
tripRouter.post('/stops/:stopId/depart', authRequired, stopEvent('depart'));
