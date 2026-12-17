import { createLogger } from './logger.js';

const log = createLogger('openbao');

/**
 * Loads KV v2 secrets from OpenBao (boomhut-secret-manager-openbao-1) into process.env
 * for keys that are not already set in the environment.
 *
 * Env vars:
 *   OPENBAO_ADDR        e.g. http://boomhut-secret-manager-openbao-1:8200
 *   OPENBAO_TOKEN       service read-only token
 *   OPENBAO_SECRET_PATH KV v2 data path, e.g. secret/data/eagles-server/prod
 */
export async function loadOpenBaoSecrets() {
  const addr = (process.env.OPENBAO_ADDR || '').trim().replace(/\/$/, '');
  const token = (process.env.OPENBAO_TOKEN || '').trim();
  const secretPath = (process.env.OPENBAO_SECRET_PATH || 'secret/data/eagles-server/prod')
    .trim()
    .replace(/^\//, '');

  if (!addr || !token) {
    return { loaded: false, count: 0 };
  }

  const url = `${addr}/v1/${secretPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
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
