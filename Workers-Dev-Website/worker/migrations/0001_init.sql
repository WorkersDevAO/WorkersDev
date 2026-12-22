-- Workers Dev D1 schema
-- Apply: npx wrangler d1 migrations apply workersdev-db --remote

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  name TEXT,
  email TEXT,
  phone TEXT,
  business TEXT,
  location TEXT,
  plan TEXT,
  subject TEXT,
  message TEXT
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  email_or_username TEXT NOT NULL,
  password TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS grok_accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  password TEXT,
  label TEXT,
  notes TEXT,
  cooldown_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS websites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT,
  cloudflare_account_id TEXT,
  github_account_id TEXT,
  cloudinary_account_id TEXT,
  grok_account_id TEXT,
  notes TEXT,
  updates TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  website TEXT,
  start_date TEXT NOT NULL,
  monthly_amount REAL NOT NULL,
  plan TEXT,
  contact_name TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  nif TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_periods (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  amount REAL NOT NULL,
  status TEXT NOT NULL,
  paid_at TEXT,
  invoice_number INTEGER,
  note TEXT,
  pdf_url TEXT,
  pdf_name TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS pending_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact_name TEXT,
  phone TEXT,
  instagram TEXT,
  facebook TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_periods_client ON payment_periods(client_id);
CREATE INDEX IF NOT EXISTS idx_periods_end ON payment_periods(period_end);
CREATE INDEX IF NOT EXISTS idx_websites_cf ON websites(cloudflare_account_id);
CREATE INDEX IF NOT EXISTS idx_websites_gh ON websites(github_account_id);
CREATE INDEX IF NOT EXISTS idx_websites_cl ON websites(cloudinary_account_id);
CREATE INDEX IF NOT EXISTS idx_accounts_type ON accounts(type);
CREATE INDEX IF NOT EXISTS idx_pending_status ON pending_clients(status);
