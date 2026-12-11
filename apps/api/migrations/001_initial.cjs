exports.up = (pgm) => {
  pgm.sql(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;

    CREATE TABLE owners (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL UNIQUE
    );
    CREATE TABLE sites (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL UNIQUE,
      city text NOT NULL,
      latitude numeric(9,6) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
      longitude numeric(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180)
    );
    CREATE TABLE locations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind text NOT NULL CHECK (kind IN ('WAREHOUSE', 'EXTERNAL')),
      site_id uuid REFERENCES sites(id),
      name text NOT NULL,
      CHECK ((kind = 'WAREHOUSE' AND site_id IS NOT NULL) OR (kind = 'EXTERNAL' AND site_id IS NULL)),
      UNIQUE (site_id, name)
    );
    CREATE UNIQUE INDEX locations_external_name_idx ON locations(name) WHERE site_id IS NULL;
    CREATE TABLE skus (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES owners(id),
      code text NOT NULL,
      name text NOT NULL,
      barcode text NOT NULL,
      unit text NOT NULL,
      UNIQUE (owner_id, code),
      UNIQUE (owner_id, barcode),
      UNIQUE (owner_id, id)
    );
    CREATE TABLE inventory_balances (
      owner_id uuid NOT NULL REFERENCES owners(id),
      sku_id uuid NOT NULL,
      location_id uuid NOT NULL REFERENCES locations(id),
      status text NOT NULL CHECK (status IN ('SELLABLE', 'QUARANTINED', 'DAMAGED', 'EXPIRED')),
      on_hand integer NOT NULL CHECK (on_hand >= 0),
      reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= on_hand),
      PRIMARY KEY (owner_id, sku_id, location_id, status),
      FOREIGN KEY (owner_id, sku_id) REFERENCES skus(owner_id, id)
    );
    CREATE TABLE inventory_transfers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL,
      sku_id uuid NOT NULL,
      from_location_id uuid NOT NULL REFERENCES locations(id),
      to_location_id uuid NOT NULL REFERENCES locations(id),
      from_status text NOT NULL CHECK (from_status IN ('SELLABLE', 'QUARANTINED', 'DAMAGED', 'EXPIRED')),
      to_status text NOT NULL CHECK (to_status IN ('SELLABLE', 'QUARANTINED', 'DAMAGED', 'EXPIRED')),
      quantity integer NOT NULL CHECK (quantity > 0),
      reason text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (from_location_id <> to_location_id OR from_status <> to_status),
      FOREIGN KEY (owner_id, sku_id) REFERENCES skus(owner_id, id)
    );
    CREATE INDEX inventory_balances_location_idx ON inventory_balances(location_id);
    CREATE INDEX inventory_transfers_stock_time_idx ON inventory_transfers(owner_id, sku_id, created_at DESC);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`DROP TABLE inventory_transfers; DROP TABLE inventory_balances; DROP TABLE skus; DROP TABLE locations; DROP TABLE sites; DROP TABLE owners;`);
};
