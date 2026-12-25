CREATE TABLE IF NOT EXISTS warehouse_movements (
  id TEXT PRIMARY KEY,
  client_code TEXT NOT NULL, name TEXT NOT NULL, sku TEXT NOT NULL, unit TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('receipt','shipment','inventory','catalog')),
  before BIGINT CHECK (before IS NULL OR before >= 0), after BIGINT CHECK (after IS NULL OR after >= 0), delta BIGINT,
  reason TEXT NOT NULL, actor_role TEXT NOT NULL, created TEXT NOT NULL,
  signature TEXT NOT NULL, supplier_id TEXT REFERENCES warehouse_suppliers(id)
);
CREATE INDEX IF NOT EXISTS warehouse_movements_history ON warehouse_movements(created,id);
