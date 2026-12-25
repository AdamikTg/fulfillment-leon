CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  inn TEXT NOT NULL,
  data TEXT NOT NULL,
  rowid BIGINT GENERATED ALWAYS AS IDENTITY
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  number TEXT NOT NULL,
  number_key TEXT NOT NULL,
  date TEXT NOT NULL,
  client TEXT NOT NULL,
  total TEXT NOT NULL,
  pdf BYTEA NOT NULL,
  request_key TEXT NOT NULL,
  created TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  rowid BIGINT GENERATED ALWAYS AS IDENTITY,
  UNIQUE(type, number_key),
  UNIQUE(request_key)
);

ALTER TABLE documents ADD COLUMN IF NOT EXISTS client_id TEXT;
CREATE INDEX IF NOT EXISTS documents_client_timeline ON documents (client_id, created DESC, rowid DESC);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  auth_version TEXT NOT NULL,
  expires BIGINT NOT NULL
);

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('staff','management'));

CREATE TABLE IF NOT EXISTS attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS resets (
  token TEXT PRIMARY KEY,
  expires BIGINT NOT NULL,
  auth_version TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS telegram_group (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  chat_id BIGINT CHECK (chat_id < 0),
  title TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  reset_at BIGINT NOT NULL DEFAULT 0
);

INSERT INTO telegram_group (singleton) VALUES (TRUE) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS telegram_connected_groups (
  chat_id BIGINT PRIMARY KEY CHECK (chat_id < 0),
  title TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT true,
  event_at BIGINT NOT NULL DEFAULT 0
);
INSERT INTO telegram_connected_groups (chat_id,title)
  SELECT chat_id,COALESCE(title,'') FROM telegram_group WHERE singleton AND chat_id IS NOT NULL
  ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS telegram_requests (
  chat_id BIGINT NOT NULL CHECK (chat_id < 0),
  message_id BIGINT NOT NULL CHECK (message_id > 0),
  sender_id BIGINT NOT NULL CHECK (sender_id > 0),
  client TEXT NOT NULL,
  service TEXT NOT NULL,
  quantity NUMERIC(18,6) NOT NULL CHECK (quantity > 0),
  price NUMERIC(14,2) NOT NULL CHECK (price >= 0),
  original_text TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (chat_id, message_id)
);

CREATE INDEX IF NOT EXISTS telegram_requests_received_at ON telegram_requests (received_at);


CREATE TABLE IF NOT EXISTS pickup_access_codes (
  code_hash TEXT PRIMARY KEY,
  telegram_id BIGINT NOT NULL,
  expires TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS pickup_staff_sessions (
  session_key TEXT PRIMARY KEY,
  telegram_id BIGINT NOT NULL,
  expires TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS pickup_invites (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  expires TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS pickup_links (
  telegram_id BIGINT PRIMARY KEY,
  client_id TEXT UNIQUE NOT NULL REFERENCES clients(id) ON DELETE CASCADE
);

CREATE SEQUENCE IF NOT EXISTS pickup_number;
CREATE TABLE IF NOT EXISTS pickups (
  id UUID PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  telegram_id BIGINT,
  number BIGINT UNIQUE,
  submitted TIMESTAMPTZ,
  address TEXT,
  phone TEXT,
  file_name TEXT,
  attachment BYTEA,
  last_message BIGINT NOT NULL DEFAULT 0,
  collected TIMESTAMPTZ,
  quantity NUMERIC(18,6),
  unit TEXT,
  delivery TEXT CHECK (delivery IN ('pending','sending','sent','failed')),
  delivery_at TIMESTAMPTZ
);
ALTER TABLE pickups ALTER COLUMN telegram_id DROP NOT NULL;
ALTER TABLE pickups ADD COLUMN IF NOT EXISTS price NUMERIC(14,2) CHECK (price >= 0);

CREATE UNIQUE INDEX IF NOT EXISTS pickup_open_draft ON pickups (telegram_id) WHERE number IS NULL;
CREATE INDEX IF NOT EXISTS pickups_customer_history ON pickups (telegram_id, number DESC);
CREATE TABLE IF NOT EXISTS pickup_stages (
  pickup_id UUID NOT NULL REFERENCES pickups(id) ON DELETE CASCADE,
  stage SMALLINT NOT NULL CHECK (stage BETWEEN 2 AND 4),
  confirmed TIMESTAMPTZ NOT NULL DEFAULT now(),
  data JSONB NOT NULL,
  delivery TEXT CHECK (delivery IN ('pending','sending','sent','failed')),
  delivery_at TIMESTAMPTZ,
  PRIMARY KEY (pickup_id,stage)
);
CREATE INDEX IF NOT EXISTS pickup_stages_pending_notice ON pickup_stages (confirmed) WHERE delivery='pending';
CREATE TABLE IF NOT EXISTS pickup_operator (
  singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
  telegram_id BIGINT,
  candidate BIGINT,
  invite_hash TEXT,
  expires TIMESTAMPTZ
);
INSERT INTO pickup_operator DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS pickup_history_chats (
  chat_id BIGINT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  label TEXT NOT NULL,
  consent TEXT NOT NULL CHECK (consent IN ('asked','select','verify','no','ready')),
  client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
  gap BOOLEAN NOT NULL DEFAULT false
);

ALTER TABLE pickup_history_chats ADD COLUMN IF NOT EXISTS display_name TEXT;

CREATE TABLE IF NOT EXISTS pickup_history_evidence (
  chat_id BIGINT NOT NULL REFERENCES pickup_history_chats(chat_id) ON DELETE CASCADE,
  message_id BIGINT NOT NULL,
  entries JSONB NOT NULL,
  PRIMARY KEY (chat_id,message_id)
);

ALTER TABLE pickups ADD COLUMN IF NOT EXISTS collected_comment TEXT;
ALTER TABLE pickups ADD COLUMN IF NOT EXISTS planned_destination TEXT;
CREATE TABLE IF NOT EXISTS pickup_waybill_revisions (
  pickup_id UUID NOT NULL REFERENCES pickups(id) ON DELETE CASCADE,
  revision BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  file_name TEXT NOT NULL,
  attachment BYTEA NOT NULL,
  replaced_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pickups_client_history ON pickups (client_id,number) WHERE number IS NOT NULL;

CREATE TABLE IF NOT EXISTS pickup_employee_sessions (
  telegram_id BIGINT PRIMARY KEY,
  auth_version TEXT NOT NULL,
  expires TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS pickup_history_links (
  chat_id BIGINT NOT NULL,
  message_id BIGINT NOT NULL,
  position SMALLINT NOT NULL CHECK (position BETWEEN 0 AND 11),
  pickup_id UUID NOT NULL REFERENCES pickups(id) ON DELETE CASCADE,
  PRIMARY KEY (chat_id,message_id,position),
  FOREIGN KEY (chat_id,message_id) REFERENCES pickup_history_evidence(chat_id,message_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS pickups_pending_notice ON pickups (number) WHERE delivery='pending';

-- Position records are kept independently of invoices, stage totals and stock.
ALTER TABLE pickups ADD COLUMN IF NOT EXISTS line_items JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE pickups ADD COLUMN IF NOT EXISTS line_items_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pickups ADD COLUMN IF NOT EXISTS waybill_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pickups ADD COLUMN IF NOT EXISTS line_items_waybill_version INTEGER;

-- A waybill and its routing receipt are committed atomically. An uncertain Telegram
-- send is not automatically repeated, since a timeout might follow successful delivery.
CREATE TABLE IF NOT EXISTS telegram_waybill_intake (
  pickup_id UUID PRIMARY KEY REFERENCES pickups(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id),
  source_chat BIGINT NOT NULL,
  source_message BIGINT NOT NULL,
  dispatch_chat BIGINT NOT NULL CHECK (dispatch_chat<>source_chat),
  content_hash TEXT NOT NULL,
  file_unique_id TEXT,
  review BOOLEAN NOT NULL,
  delivery TEXT NOT NULL DEFAULT 'pending' CHECK (delivery IN ('pending','sending','sent','failed','unknown')),
  UNIQUE (client_id,content_hash), UNIQUE(client_id,file_unique_id), UNIQUE(source_chat,source_message)
);
CREATE TABLE IF NOT EXISTS warehouse_suppliers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) > 0),
  contact TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);
CREATE TABLE IF NOT EXISTS warehouse_movements (
  id TEXT PRIMARY KEY,
  client_code TEXT NOT NULL, name TEXT NOT NULL, sku TEXT NOT NULL, unit TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('receipt','shipment','inventory','catalog')),
  before BIGINT CHECK (before IS NULL OR before >= 0), after BIGINT CHECK (after IS NULL OR after >= 0), delta BIGINT,
  reason TEXT NOT NULL, actor_role TEXT NOT NULL, created TEXT NOT NULL,
  signature TEXT NOT NULL, supplier_id TEXT REFERENCES warehouse_suppliers(id)
);
CREATE INDEX IF NOT EXISTS warehouse_movements_history ON warehouse_movements(created,id);
CREATE TABLE IF NOT EXISTS warehouse_pickup_receipts (
  pickup_id TEXT PRIMARY KEY, number TEXT NOT NULL, created TEXT NOT NULL,
  positions INTEGER NOT NULL CHECK (positions > 0), line_items_revision INTEGER NOT NULL, waybill_version INTEGER NOT NULL
);
