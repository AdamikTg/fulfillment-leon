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

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  auth_version TEXT NOT NULL,
  expires BIGINT NOT NULL
);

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
