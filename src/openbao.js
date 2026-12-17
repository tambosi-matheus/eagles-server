import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createLogger } from './logger.js';

const log = createLogger('openbao');

function requestJson(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;

    const options = {
      method,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      headers,
      timeout: timeoutMs,
    };

    if (isHttps) {
      const caPath = process.env.OPENBAO_CA_CERT || process.env.NODE_EXTRA_CA_CERTS || '';
      if (caPath && fs.existsSync(caPath)) {
        options.ca = fs.readFileSync(caPath);
      }
      const servername = (process.env.OPENBAO_TLS_SERVERNAME || 'localhost').trim();
      if (servername) {
        options.servername = servername;
      }
    }

    const req = transport.request(options, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        let json = {};
        try {
          json = raw ? JSON.parse(raw) : {};
        } catch {
          json = {};
        }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode || 0, json });
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
    req.on('error', reject);

    if (body) {
      req.write(body);
    }
    req.end();
  });
}

async function loginWithUserpass(addr, username, password) {
  const res = await requestJson(
    `${addr}/v1/auth/userpass/login/${encodeURIComponent(username)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    }
  );
  if (!res.ok) {
    log.warn('loadOpenBaoSecrets', 'OpenBao userpass login failed', { status: res.status, username });
    return '';
  }
  return String(res.json?.auth?.client_token || '').trim();
}

/**
 * Loads KV v2 secrets from OpenBao (boomhut-secret-manager-openbao-1) into process.env
 * for keys that are not already set in the environment.
 *
 * Env vars:
 *   OPENBAO_ADDR           e.g. https://boomhut-secret-manager-openbao-1:8200
 *   OPENBAO_TOKEN          service read-only token (optional if userpass is used)
 *   OPENBAO_USERNAME       userpass username (used when OPENBAO_TOKEN is empty)
 *   OPENBAO_PASSWORD       userpass password (used when OPENBAO_TOKEN is empty)
 *   OPENBAO_SECRET_PATH    KV v2 data path, e.g. kv/data/musicdash/eagles-server/prod
 *   OPENBAO_TLS_SERVERNAME TLS SNI/hostname override (default: localhost)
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

  try {
    if (!token && username && password) {
      token = await loginWithUserpass(addr, username, password);
      if (!token) return { loaded: false, count: 0 };
    }

    const res = await requestJson(`${addr}/v1/${secretPath}`, {
      headers: { 'X-Vault-Token': token },
    });
    if (!res.ok) {
      log.warn('loadOpenBaoSecrets', 'OpenBao request failed', { status: res.status, path: secretPath });
      return { loaded: false, count: 0 };
    }
    const data = res.json?.data?.data || res.json?.data || {};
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
  }
}
