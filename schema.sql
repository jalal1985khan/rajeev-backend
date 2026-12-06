CREATE TABLE IF NOT EXISTS monitor_accounts (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS monitor_rounds (
  account_id uuid NOT NULL REFERENCES monitor_accounts(id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence >= 0),
  payload jsonb NOT NULL,
  PRIMARY KEY (account_id, device_id, sequence)
);

CREATE TABLE IF NOT EXISTS monitor_import_documents (
  account_id uuid NOT NULL REFERENCES monitor_accounts(id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  name text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (account_id, device_id, name)
);

CREATE TABLE IF NOT EXISTS monitor_session_limits (
  account_id uuid PRIMARY KEY REFERENCES monitor_accounts(id) ON DELETE CASCADE,
  payload jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS monitor_sessions (
  account_id uuid NOT NULL REFERENCES monitor_accounts(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  start_balance numeric NOT NULL CHECK (start_balance >= 0),
  limits jsonb NOT NULL,
  PRIMARY KEY (account_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS monitor_sessions_one_active
ON monitor_sessions (account_id) WHERE ended_at IS NULL;

ALTER TABLE monitor_sessions
  ADD COLUMN IF NOT EXISTS balance numeric CHECK (balance >= 0),
  ADD COLUMN IF NOT EXISTS balance_sequence bigint NOT NULL DEFAULT -1,
  ADD COLUMN IF NOT EXISTS end_reason text;

CREATE TABLE IF NOT EXISTS monitor_browser_observations (
  account_id uuid NOT NULL REFERENCES monitor_accounts(id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  observed_at bigint NOT NULL,
  snapshot jsonb NOT NULL,
  PRIMARY KEY (account_id, device_id)
);

CREATE TABLE IF NOT EXISTS monitor_runtime_documents (
  account_id uuid NOT NULL REFERENCES monitor_accounts(id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  name text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (account_id, device_id, name)
);

CREATE TABLE IF NOT EXISTS monitor_preferences (
  account_id uuid PRIMARY KEY REFERENCES monitor_accounts(id) ON DELETE CASCADE,
  payload jsonb NOT NULL
);
