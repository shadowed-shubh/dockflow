exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE shipment_route_stops (
      shipment_id uuid NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
      sequence integer NOT NULL CHECK (sequence > 0),
      site_id uuid NOT NULL REFERENCES sites(id),
      PRIMARY KEY (shipment_id, sequence),
      UNIQUE (shipment_id, site_id)
    );
    CREATE INDEX shipment_route_stops_site_idx ON shipment_route_stops(site_id);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`DROP TABLE shipment_route_stops;`);
};
