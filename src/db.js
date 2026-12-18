import pg from 'pg';
import { createLogger } from './logger.js';

const { Pool } = pg;
const log = createLogger('db');

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  password_hash TEXT,
  photo_url TEXT NOT NULL DEFAULT '',
  lucky_number TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS photo_url TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS lucky_number TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS user_devices (
  device_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  shown_name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#ff4d00',
  device_type TEXT NOT NULL DEFAULT 'phone',
  can_share_location BOOLEAN NOT NULL DEFAULT TRUE,
  created_at BIGINT NOT NULL
);

ALTER TABLE user_devices ADD COLUMN IF NOT EXISTS device_type TEXT NOT NULL DEFAULT 'phone';
ALTER TABLE user_devices ADD COLUMN IF NOT EXISTS can_share_location BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  date TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  distance_label TEXT NOT NULL DEFAULT '',
  map_id TEXT NOT NULL,
  invite_code TEXT UNIQUE NOT NULL,
  banner_active BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'live',
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  stages JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at BIGINT NOT NULL
);

ALTER TABLE runs ADD COLUMN IF NOT EXISTS stages JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS run_subscriptions (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shown_name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#ff4d00',
  device_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  stage_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  subscribed_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (run_id, user_id)
);

ALTER TABLE run_subscriptions ADD COLUMN IF NOT EXISTS stage_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS training_plans (
  user_id TEXT PRIMARY KEY,
  goal TEXT NOT NULL DEFAULT 'Plano Eagles Run Club',
  weekly_target_km DOUBLE PRECISION NOT NULL DEFAULT 0,
  weeks JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS training_templates (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'intervals',
  description TEXT NOT NULL DEFAULT '',
  blocks JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS member_invites (
  code TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'admin',
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  used_at BIGINT,
  used_by TEXT
);
`;

export class Database {
  constructor(connectionString) {
    this.connectionString = connectionString || '';
    this.pool = this.connectionString
      ? new Pool({ connectionString: this.connectionString, max: 10 })
      : null;
    this.ready = false;
  }

  get enabled() {
    return Boolean(this.pool);
  }

  async init() {
    if (!this.pool) return false;
    await this.pool.query(SCHEMA_SQL);
    this.ready = true;
    log.info(null, 'PostgreSQL connected and schema verified');
    return true;
  }

  query(text, params = []) {
    if (!this.pool) throw new Error('Database not configured');
    return this.pool.query(text, params);
  }

  /**
   * Fire-and-forget write helper for write-through caches with structured error logging.
   */
  persist(label, text, params = []) {
    if (!this.pool) return;
    this.pool.query(text, params).catch((err) => {
      log.error(label, 'PostgreSQL write failed', { error: err.message });
    });
  }

  async close() {
    if (this.pool) {
      await this.pool.end();
      this.ready = false;
    }
  }
}
