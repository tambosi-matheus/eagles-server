import { createLogger } from './logger.js';

const log = createLogger('openbao');

async function loginWithUserpass(addr, username, password, signal) {
  const res = await fetch(`${addr}/v1/auth/userpass/login/${encodeURIComponent(username)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
    signal,
  });
  if (!res.ok) {
    log.warn('loadOpenBaoSecrets', 'OpenBao userpass login failed', { status: res.status, username });
    return '';
  }
  const payload = await res.json();
  return String(payload?.auth?.client_token || '').trim();
}

/**
 * Loads KV v2 secrets from OpenBao (boomhut-secret-manager-openbao-1) into process.env
 * for keys that are not already set in the environment.
 *
 * Env vars:
 *   OPENBAO_ADDR        e.g. https://boomhut-secret-manager-openbao-1:8200
 *   OPENBAO_TOKEN       service read-only token (optional if userpass is used)
 *   OPENBAO_USERNAME    userpass username (used when OPENBAO_TOKEN is empty)
 *   OPENBAO_PASSWORD    userpass password (used when OPENBAO_TOKEN is empty)
 *   OPENBAO_SECRET_PATH KV v2 data path, e.g. kv/data/musicdash/eagles-server/prod
 */
export async function loadOpenBaoSecrets() {
  const addr = (process.env.OPENBAO_ADDR || '').trim().replace(/\/$/, '');
  let token = (process.env.OPENBAO_TOKEN || '').trim();
  const username = (process.env.OPENBAO_USERNAME || '').trim();
  const password = (process.env.OPENBAO_PASSWORD || '').trim();
  const secretPath = (process.env.OPENBAO_SECRET_PATH || 'kv/data/musicdash/eagles-server/prod')
    .trim()
    .replace(/^\//, '');

  if (!addr || (!token && (!username || !password))) {
    return { loaded: false, count: 0 };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    if (!token && username && password) {
      token = await loginWithUserpass(addr, username, password, controller.signal);
      if (!token) return { loaded: false, count: 0 };
    }

    const url = `${addr}/v1/${secretPath}`;
    const res = await fetch(url, {
      headers: { 'X-Vault-Token': token },
      signal: controller.signal,
    });
    if (!res.ok) {
      log.warn('loadOpenBaoSecrets', 'OpenBao request failed', { status: res.status, path: secretPath });
      return { loaded: false, count: 0 };
    }
    const payload = await res.json();
    const data = payload?.data?.data || payload?.data || {};
    let count = 0;
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined && value !== null && !process.env[key]) {
        process.env[key] = String(value);
        count++;
      }
    }
    log.info('loadOpenBaoSecrets', 'Loaded secrets from OpenBao', { path: secretPath, count });
    return { loaded: true, count };
  } catch (err) {
    log.warn('loadOpenBaoSecrets', 'Could not reach OpenBao', { path: secretPath, error: err.message });
    return { loaded: false, count: 0 };
  } finally {
    clearTimeout(timer);
  }
}
