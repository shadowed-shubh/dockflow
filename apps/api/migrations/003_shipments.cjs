exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE shipments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES owners(id),
      origin_site_id uuid NOT NULL REFERENCES sites(id),
      destination_site_id uuid NOT NULL REFERENCES sites(id),
      state text NOT NULL DEFAULT 'PLANNED' CHECK (state IN ('PLANNED', 'ALLOCATED', 'SHIPPED', 'RECEIVED', 'CANCELED')),
      created_by uuid NOT NULL REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (origin_site_id <> destination_site_id),
      UNIQUE (id, owner_id)
    );
    CREATE TABLE shipment_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shipment_id uuid NOT NULL,
      owner_id uuid NOT NULL,
      sku_id uuid NOT NULL,
      expected_qty integer NOT NULL CHECK (expected_qty > 0),
      FOREIGN KEY (shipment_id, owner_id) REFERENCES shipments(id, owner_id),
      FOREIGN KEY (owner_id, sku_id) REFERENCES skus(owner_id, id),
      UNIQUE (shipment_id, sku_id),
      UNIQUE (id, owner_id, sku_id)
    );
    CREATE TABLE reservations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shipment_line_id uuid NOT NULL,
      owner_id uuid NOT NULL,
      sku_id uuid NOT NULL,
      location_id uuid NOT NULL,
      status text NOT NULL CHECK (status IN ('SELLABLE', 'QUARANTINED', 'DAMAGED', 'EXPIRED')),
      quantity integer NOT NULL CHECK (quantity > 0),
      state text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE', 'RELEASED', 'CONSUMED')),
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (shipment_line_id, owner_id, sku_id) REFERENCES shipment_lines(id, owner_id, sku_id),
      FOREIGN KEY (owner_id, sku_id, location_id, status) REFERENCES inventory_balances(owner_id, sku_id, location_id, status)
    );
    CREATE INDEX shipments_owner_state_idx ON shipments(owner_id, state, created_at DESC);
    CREATE INDEX shipment_lines_shipment_idx ON shipment_lines(shipment_id);
    CREATE INDEX reservations_line_state_idx ON reservations(shipment_line_id, state);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`DROP TABLE reservations; DROP TABLE shipment_lines; DROP TABLE shipments;`);
};
