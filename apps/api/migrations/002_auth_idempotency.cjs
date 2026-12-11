exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text NOT NULL UNIQUE,
      password_hash text NOT NULL,
      role text NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE inventory_transfers ADD COLUMN actor_id uuid;
    ALTER TABLE inventory_transfers
      ADD CONSTRAINT inventory_transfers_actor_fk FOREIGN KEY (actor_id) REFERENCES users(id);
    CREATE TABLE idempotency_keys (
      actor_id uuid NOT NULL REFERENCES users(id),
      operation text NOT NULL,
      key text NOT NULL,
      fingerprint text NOT NULL,
      response jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (actor_id, operation, key)
    );
    CREATE TABLE audit_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      actor_id uuid REFERENCES users(id),
      entity text NOT NULL,
      entity_id uuid NOT NULL,
      action text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE INDEX audit_events_entity_time_idx ON audit_events(entity, entity_id, created_at DESC);
  `);
};

exports.down = (pgm) => {
  pgm.sql(`DROP TABLE audit_events; DROP TABLE idempotency_keys; ALTER TABLE inventory_transfers DROP CONSTRAINT inventory_transfers_actor_fk; DROP TABLE users;`);
};
