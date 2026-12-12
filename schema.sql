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

CREATE TABLE IF NOT EXISTS monitor_wager_instructions (
  account_id uuid NOT NULL,
  id uuid NOT NULL,
  session_id uuid NOT NULL,
  device_id uuid NOT NULL,
  capture_id uuid NOT NULL,
  round_id text NOT NULL CHECK (round_id ~ '^[A-Za-z0-9_-]{5,40}$'),
  player smallint NOT NULL CHECK (player BETWEEN 8 AND 11),
  stake numeric(12,2) NOT NULL CHECK (stake > 0),
  minimum_odds numeric(10,4) NOT NULL CHECK (minimum_odds > 1 AND minimum_odds < 1000),
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'offered' CHECK (
    state IN ('offered', 'submitting', 'unconfirmed', 'declined', 'settled')
  ),
  receipt jsonb,
  PRIMARY KEY (account_id, id),
  FOREIGN KEY (account_id, session_id) REFERENCES monitor_sessions(account_id, id) ON DELETE CASCADE,
  UNIQUE (account_id, round_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS monitor_wager_instructions_one_pending
ON monitor_wager_instructions (account_id) WHERE state IN ('offered', 'submitting', 'unconfirmed');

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

CREATE TABLE IF NOT EXISTS monitor_users (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES monitor_accounts(id),
  device_id uuid NOT NULL,
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  admin boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS monitor_login_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES monitor_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

-- A claim records an approval, not a confirmed exchange receipt. Never reissue it
-- after a lost HTTP response or when a second desktop sees the same market.
CREATE TABLE IF NOT EXISTS monitor_play_claims (
  account_id uuid NOT NULL,
  round_id text NOT NULL,
  session_id uuid NOT NULL,
  device_id uuid NOT NULL,
  observed_at bigint NOT NULL,
  instruction jsonb NOT NULL,
  PRIMARY KEY (account_id, round_id),
  FOREIGN KEY (account_id, session_id) REFERENCES monitor_sessions(account_id, id) ON DELETE CASCADE
);
