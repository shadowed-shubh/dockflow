exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE trucks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      registration text NOT NULL UNIQUE,
      active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE drivers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL UNIQUE,
      active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE trips (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      truck_id uuid NOT NULL REFERENCES trucks(id),
      driver_id uuid NOT NULL REFERENCES drivers(id),
      state text NOT NULL DEFAULT 'ASSIGNED' CHECK (state IN ('ASSIGNED', 'ACTIVE', 'COMPLETED')),
      created_by uuid NOT NULL REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      started_at timestamptz,
      completed_at timestamptz
    );
    CREATE UNIQUE INDEX trips_truck_active_idx ON trips(truck_id) WHERE state IN ('ASSIGNED', 'ACTIVE');
    CREATE UNIQUE INDEX trips_driver_active_idx ON trips(driver_id) WHERE state IN ('ASSIGNED', 'ACTIVE');
    CREATE TABLE trip_shipments (
      trip_id uuid NOT NULL REFERENCES trips(id),
      shipment_id uuid NOT NULL UNIQUE REFERENCES shipments(id),
      PRIMARY KEY (trip_id, shipment_id),
      UNIQUE (trip_id)
    );
    CREATE TABLE trip_stops (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      trip_id uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      site_id uuid NOT NULL REFERENCES sites(id),
      sequence integer NOT NULL CHECK (sequence > 0),
      arrived_at timestamptz,
      departed_at timestamptz,
      CHECK (departed_at IS NULL OR (arrived_at IS NOT NULL AND departed_at >= arrived_at)),
      UNIQUE (trip_id, sequence)
    );
    CREATE INDEX trip_stops_site_idx ON trip_stops(site_id);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`DROP TABLE trip_stops; DROP TABLE trip_shipments; DROP TABLE trips; DROP TABLE drivers; DROP TABLE trucks;`);
};
