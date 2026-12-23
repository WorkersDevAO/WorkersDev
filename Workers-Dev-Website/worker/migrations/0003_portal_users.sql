-- Portal identity: one login → many client subscription rows
-- Apply: npx wrangler d1 migrations apply workersdev-db --remote

CREATE TABLE IF NOT EXISTS portal_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE clients ADD COLUMN portal_user_id TEXT REFERENCES portal_users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_clients_portal_user_id ON clients(portal_user_id);
CREATE INDEX IF NOT EXISTS idx_portal_users_username ON portal_users(username);

-- Sessions gain portal_user_id (new logins use this; old client_id sessions expire naturally)
ALTER TABLE portal_sessions ADD COLUMN portal_user_id TEXT;
CREATE INDEX IF NOT EXISTS idx_portal_sessions_puid ON portal_sessions(portal_user_id);
