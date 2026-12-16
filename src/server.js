import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MapManager } from './maps.js';
import { PasskeyManager } from './passkeys.js';
import { RunnerStore } from './store.js';
import { createLogger } from './logger.js';
import {
  buildClearSessionCookie,
  buildSecurityHeaders,
  buildSessionCookie,
  createRateLimiter,
  createSessionToken,
  getClientIp,
  hasValidSessionCookie,
  timingSafeEqualStr,
  verifyApiKey,
  verifyAppRequest,
} from './security.js';

const log = createLogger('server');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DEV_OPEN_AUTH = process.env.DEV_OPEN_AUTH === 'true';
const ROUTE_FILE =
  process.env.ROUTE_FILE || path.resolve(__dirname, '../data/curitiba-route.json');
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const API_KEY = process.env.INGEST_API_KEY || '';
const APP_API_TOKEN = process.env.APP_API_TOKEN || '';
const ADMIN_PASSWORD =
  process.env.ADMIN_PASSWORD || process.env.AUTH_PASSWORD || process.env.ADMIN_SETUP_TOKEN || '';
const ADMIN_SETUP_TOKEN = process.env.ADMIN_SETUP_TOKEN || '';
const PASSKEY_STORE_FILE =
  process.env.PASSKEY_STORE_FILE || path.resolve(__dirname, '../auth/passkeys.json');
const MAPS_DIR = process.env.MAPS_DIR || path.resolve(__dirname, '../maps');
const WEBAUTHN_RP_ID = process.env.WEBAUTHN_RP_ID || '';
const WEBAUTHN_ORIGIN = (process.env.WEBAUTHN_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const SESSION_SECRET =
  process.env.SESSION_SECRET ||
  (ADMIN_PASSWORD || APP_API_TOKEN || ADMIN_SETUP_TOKEN || API_KEY
    ? crypto
        .createHash('sha256')
        .update(`eagles-session:${ADMIN_PASSWORD}:${APP_API_TOKEN}:${ADMIN_SETUP_TOKEN}:${API_KEY}`)
        .digest('hex')
    : '');
const ALLOWED_ORIGINS = (
  process.env.ALLOWED_ORIGINS ||
  'https://eaglesrunclub.com,https://www.eaglesrunclub.com,https://eagles.boomhut.dev,http://localhost:3000'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const SEED_ROUTE_FILES = [
  path.resolve(__dirname, '../data/maratona-curitiba-5k.json'),
  path.resolve(__dirname, '../data/maratona-curitiba-10k.json'),
  path.resolve(__dirname, '../data/maratona-curitiba-21k.json'),
  path.resolve(__dirname, '../data/maratona-curitiba-42k.json'),
];

const mapManager = new MapManager({
  mapsDir: MAPS_DIR,
  defaultRouteFile: ROUTE_FILE,
  seedRouteFiles: SEED_ROUTE_FILES,
});
const store = new RunnerStore(mapManager);
const passkeys = new PasskeyManager({
  storeFile: PASSKEY_STORE_FILE,
  rpName: 'Eagles Run Club Admin',
  rpID: WEBAUTHN_RP_ID,
  expectedOrigins: WEBAUTHN_ORIGIN,
});

const apiLimiter = createRateLimiter({ windowMs: 60_000, max: 300 });
const loginLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: 10 });

function isHttpsRequest(req) {
  return String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
}

function sendJson(req, res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...buildSecurityHeaders(req, ALLOWED_ORIGINS),
    ...extraHeaders,
  });
  res.end(body);
}

function redirectToLogin(req, res, nextPath = '/') {
  const safeNext =
    typeof nextPath === 'string' && nextPath.startsWith('/') && !nextPath.startsWith('//')
      ? nextPath
      : '/';
  res.writeHead(302, {
    Location: `/login?next=${encodeURIComponent(safeNext)}`,
    ...buildSecurityHeaders(req, ALLOWED_ORIGINS),
  });
  res.end();
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 5_000_000) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, reqPath, res) {
  let safePath = reqPath;
  if (safePath === '/') {
    safePath = '/index.html';
  } else if (safePath === '/devices' || safePath === '/devices/') {
    safePath = '/devices.html';
  } else if (safePath === '/map' || safePath === '/map/') {
    safePath = '/map.html';
  } else if (safePath === '/login' || safePath === '/login/') {
    safePath = '/login.html';
  }
  const fullPath = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, buildSecurityHeaders(req, ALLOWED_ORIGINS));
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        ...buildSecurityHeaders(req, ALLOWED_ORIGINS),
      });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ...buildSecurityHeaders(req, ALLOWED_ORIGINS),
    });
    res.end(content);
  });
}

function isApiKeyAuthed(req) {
  return verifyApiKey(req, API_KEY);
}

function isSessionAuthed(req) {
  if (DEV_OPEN_AUTH) return true;
  return hasValidSessionCookie(req, SESSION_SECRET);
}

function isAppAuthed(req, pathname) {
  return verifyAppRequest(req, pathname, { appToken: APP_API_TOKEN }).ok;
}

function canReadAppApi(req, pathname) {
  return isAppAuthed(req, pathname) || isSessionAuthed(req) || isApiKeyAuthed(req);
}

function canControlAdmin(req) {
  return isSessionAuthed(req) || isApiKeyAuthed(req);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, buildSecurityHeaders(req, ALLOWED_ORIGINS));
    res.end();
    return;
  }

  // Rate limit all /api/* requests per client IP
  if (url.pathname.startsWith('/api/')) {
    const ip = getClientIp(req);
    const limit = apiLimiter(ip);
    if (!limit.allowed) {
      return sendJson(
        req,
        res,
        429,
        { error: 'Too many requests. Please try again shortly.' },
        { 'Retry-After': String(limit.retryAfterSeconds) }
      );
    }
  }

  // Public login screen, brand icon + PWA manifest
  if (
    req.method === 'GET' &&
    (url.pathname === '/login' ||
      url.pathname === '/login/' ||
      url.pathname === '/manifest.json' ||
      url.pathname === '/eagles-icon.png' ||
      url.pathname === '/favicon.ico')
  ) {
    return serveStatic(req, url.pathname === '/favicon.ico' ? '/eagles-icon.png' : url.pathname, res);
  }

  // Web session login (rate-limited)
  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    const ip = getClientIp(req);
    const limit = loginLimiter(ip);
    if (!limit.allowed) {
      return sendJson(
        req,
        res,
        429,
        { error: 'Too many sign-in attempts. Please wait a few minutes.' },
        { 'Retry-After': String(limit.retryAfterSeconds) }
      );
    }
    try {
      const body = await readJsonBody(req);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!ADMIN_PASSWORD || !timingSafeEqualStr(password, ADMIN_PASSWORD)) {
        return sendJson(req, res, 401, { error: 'Invalid access code.' });
      }
      const token = createSessionToken(SESSION_SECRET);
      return sendJson(
        req,
        res,
        200,
        { ok: true },
        { 'Set-Cookie': buildSessionCookie(token, { secure: isHttpsRequest(req) }) }
      );
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Web session logout
  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    return sendJson(
      req,
      res,
      200,
      { ok: true },
      { 'Set-Cookie': buildClearSessionCookie({ secure: isHttpsRequest(req) }) }
    );
  }

  // Passkey status
  if (req.method === 'GET' && url.pathname === '/api/auth/passkey/status') {
    const authenticated = isSessionAuthed(req);
    return sendJson(req, res, 200, {
      hasPasskeys: passkeys.hasPasskeys(),
      setupEnabled: Boolean(ADMIN_SETUP_TOKEN),
      passwordEnabled: Boolean(ADMIN_PASSWORD),
      authenticated,
      ...(authenticated
        ? { count: passkeys.credentials.length, passkeys: passkeys.listPublicPasskeys() }
        : {}),
    });
  }

  // Passkey registration options
  if (req.method === 'POST' && url.pathname === '/api/auth/passkey/register/options') {
    const ip = getClientIp(req);
    const limit = loginLimiter(ip);
    if (!limit.allowed) {
      return sendJson(
        req,
        res,
        429,
        { error: 'Too many attempts. Please wait a few minutes.' },
        { 'Retry-After': String(limit.retryAfterSeconds) }
      );
    }
    try {
      const body = await readJsonBody(req);
      const setupToken = typeof body.setupToken === 'string' ? body.setupToken : '';
      const canEnroll =
        isSessionAuthed(req) ||
        (Boolean(ADMIN_SETUP_TOKEN) && timingSafeEqualStr(setupToken, ADMIN_SETUP_TOKEN));
      if (!canEnroll) {
        return sendJson(req, res, 401, {
          error: 'Invalid setup token or admin session required to enroll a passkey.',
        });
      }
      const { challengeId, options } = await passkeys.createRegistrationOptions(req);
      return sendJson(req, res, 200, { challengeId, options });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Passkey registration verify
  if (req.method === 'POST' && url.pathname === '/api/auth/passkey/register/verify') {
    const ip = getClientIp(req);
    const limit = loginLimiter(ip);
    if (!limit.allowed) {
      return sendJson(
        req,
        res,
        429,
        { error: 'Too many attempts. Please wait a few minutes.' },
        { 'Retry-After': String(limit.retryAfterSeconds) }
      );
    }
    try {
      const body = await readJsonBody(req);
      const setupToken = typeof body.setupToken === 'string' ? body.setupToken : '';
      const canEnroll =
        isSessionAuthed(req) ||
        (Boolean(ADMIN_SETUP_TOKEN) && timingSafeEqualStr(setupToken, ADMIN_SETUP_TOKEN));
      if (!canEnroll) {
        return sendJson(req, res, 401, {
          error: 'Invalid setup token or admin session required to enroll a passkey.',
        });
      }
      const saved = await passkeys.verifyRegistration(req, {
        challengeId: body.challengeId,
        response: body.response,
        label: body.label,
      });
      const token = createSessionToken(SESSION_SECRET);
      return sendJson(
        req,
        res,
        200,
        { ok: true, passkey: saved },
        { 'Set-Cookie': buildSessionCookie(token, { secure: isHttpsRequest(req) }) }
      );
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Passkey login options
  if (req.method === 'POST' && url.pathname === '/api/auth/passkey/login/options') {
    const ip = getClientIp(req);
    const limit = loginLimiter(ip);
    if (!limit.allowed) {
      return sendJson(
        req,
        res,
        429,
        { error: 'Too many sign-in attempts. Please wait a few minutes.' },
        { 'Retry-After': String(limit.retryAfterSeconds) }
      );
    }
    try {
      const { challengeId, options } = await passkeys.createAuthenticationOptions(req);
      return sendJson(req, res, 200, { challengeId, options });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Passkey login verify
  if (req.method === 'POST' && url.pathname === '/api/auth/passkey/login/verify') {
    const ip = getClientIp(req);
    const limit = loginLimiter(ip);
    if (!limit.allowed) {
      return sendJson(
        req,
        res,
        429,
        { error: 'Too many sign-in attempts. Please wait a few minutes.' },
        { 'Retry-After': String(limit.retryAfterSeconds) }
      );
    }
    try {
      const body = await readJsonBody(req);
      const matched = await passkeys.verifyAuthentication(req, {
        challengeId: body.challengeId,
        response: body.response,
      });
      const token = createSessionToken(SESSION_SECRET);
      return sendJson(
        req,
        res,
        200,
        { ok: true, passkey: matched },
        { 'Set-Cookie': buildSessionCookie(token, { secure: isHttpsRequest(req) }) }
      );
    } catch (err) {
      return sendJson(req, res, 401, { error: err.message });
    }
  }

  // Health check
  if (req.method === 'GET' && url.pathname === '/api/health') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    const primary = mapManager.getPrimaryMap();
    return sendJson(req, res, 200, {
      ok: true,
      route: primary.name,
      totalKm: Number((primary.totalMeters / 1000).toFixed(2)),
      openMapCount: mapManager.getOpenMaps().length,
      runnerCount: store.runners.size,
      routeSession: store.getRouteSession(),
    });
  }

  // Full marathon route geometry + all open maps
  if (req.method === 'GET' && url.pathname === '/api/route') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    return sendJson(req, res, 200, mapManager.getPublicRoutePayload());
  }

  // Map management: list all maps, open maps, and runner assignments
  if (req.method === 'GET' && url.pathname === '/api/maps') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    return sendJson(req, res, 200, {
      ...mapManager.getState(),
      knownDevices: store.listKnownDevices(),
    });
  }

  // Map management: add a new map (GPX or JSON)
  if (req.method === 'POST' && url.pathname === '/api/maps') {
    if (!canControlAdmin(req)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    try {
      const body = await readJsonBody(req);
      const created = mapManager.addMap({
        name: body.name,
        distanceLabel: body.distanceLabel,
        city: body.city,
        color: body.color,
        gpx: body.gpx,
        json: body.json,
        open: body.open !== false,
        setPrimary: Boolean(body.setPrimary),
      });
      store.recomputeAll();
      return sendJson(req, res, 201, { ok: true, map: created, state: mapManager.getState() });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Map management: change current primary map
  if (req.method === 'POST' && url.pathname === '/api/maps/select') {
    if (!canControlAdmin(req)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    try {
      const body = await readJsonBody(req);
      const state = mapManager.setPrimaryMap(body.mapId);
      store.recomputeAll();
      return sendJson(req, res, 200, { ok: true, ...state });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Map management: toggle a map open/closed
  if (req.method === 'POST' && url.pathname === '/api/maps/open') {
    if (!canControlAdmin(req)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    try {
      const body = await readJsonBody(req);
      const state = mapManager.setMapOpen(body.mapId, Boolean(body.open));
      store.recomputeAll();
      return sendJson(req, res, 200, { ok: true, ...state });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Map management: assign a runner to a specific open map (or null for default)
  if (req.method === 'POST' && url.pathname === '/api/maps/assign') {
    if (!canControlAdmin(req)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    try {
      const body = await readJsonBody(req);
      const state = mapManager.assignDevice(body.runnerId, body.mapId || null);
      store.recomputeAll();
      return sendJson(req, res, 200, { ok: true, ...state });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Map management: delete a map
  if (req.method === 'POST' && url.pathname === '/api/maps/delete') {
    if (!canControlAdmin(req)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    try {
      const body = await readJsonBody(req);
      const state = mapManager.deleteMap(body.mapId);
      store.recomputeAll();
      return sendJson(req, res, 200, { ok: true, ...state });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Snapshot of all runners
  if (req.method === 'GET' && url.pathname === '/api/state') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    return sendJson(req, res, 200, store.getSnapshot());
  }

  // Live SSE stream for map viewers
  if (req.method === 'GET' && url.pathname === '/api/stream') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      ...buildSecurityHeaders(req, ALLOWED_ORIGINS),
    });

    res.write(`event: snapshot\ndata: ${JSON.stringify(store.getSnapshot())}\n\n`);

    const unsubscribe = store.subscribe((event, payload) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    });

    const heartbeat = setInterval(() => {
      res.write(`event: tick\ndata: ${JSON.stringify(store.getSnapshot())}\n\n`);
    }, 3000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
    return;
  }

  // Active runners list & route session status
  if (req.method === 'GET' && url.pathname === '/api/runners') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    return sendJson(req, res, 200, {
      runners: store.listKnownDevices(),
      routeSession: store.getRouteSession(),
    });
  }

  // Rename a runner
  if (req.method === 'POST' && url.pathname === '/api/runners/rename') {
    if (!canControlAdmin(req)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    try {
      const body = await readJsonBody(req);
      const updated = store.renameRunner(body.runnerId, body.name);
      return sendJson(req, res, 200, {
        ok: true,
        runner: updated,
        runners: store.listKnownDevices(),
      });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Remove a runner from live tracking
  if (req.method === 'POST' && url.pathname === '/api/runners/remove') {
    if (!canControlAdmin(req)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    try {
      const body = await readJsonBody(req);
      const removed = store.removeRunner(body.runnerId);
      return sendJson(req, res, 200, {
        ok: true,
        removed,
        runners: store.listKnownDevices(),
      });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Begin / End Route Tracking session (resets distance to 0m at start time for overlap disambiguation)
  if (req.method === 'POST' && url.pathname === '/api/tracking') {
    if (!canControlAdmin(req)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    try {
      const body = await readJsonBody(req);
      const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
      if (action !== 'start' && action !== 'stop') {
        return sendJson(req, res, 400, { error: 'Invalid action: expected "start" or "stop".' });
      }

      if (action === 'start') {
        const routeSession = store.startRouteTracking(Date.now());
        log.info('POST /api/tracking', 'Route tracking started', {
          startedAt: routeSession.startedAt,
          runners: store.runners.size,
        });
        return sendJson(req, res, 200, {
          ok: true,
          routeSession,
          runners: store.listKnownDevices(),
        });
      }

      const routeSession = store.stopRouteTracking();
      log.info('POST /api/tracking', 'Route tracking ended');
      return sendJson(req, res, 200, {
        ok: true,
        routeSession,
        runners: store.listKnownDevices(),
      });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Ingest runner location pings from mobile app / browser Geolocation API
  if (req.method === 'POST' && url.pathname === '/api/locations') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    try {
      const body = await readJsonBody(req);
      const pings = Array.isArray(body) ? body : Array.isArray(body.pings) ? body.pings : [body];
      const results = pings.map((p) => store.ingestPing(p));
      return sendJson(req, res, 200, { accepted: results.length, runners: results });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Protected web UI (/, /devices, /map, and static assets)
  if (req.method === 'GET') {
    if (!isSessionAuthed(req)) {
      const isPage =
        url.pathname === '/' ||
        url.pathname === '/devices' ||
        url.pathname === '/devices/' ||
        url.pathname === '/map' ||
        url.pathname === '/map/' ||
        url.pathname.endsWith('.html');
      if (isPage) {
        return redirectToLogin(req, res, url.pathname + url.search);
      }
      res.writeHead(401, {
        'Content-Type': 'text/plain; charset=utf-8',
        ...buildSecurityHeaders(req, ALLOWED_ORIGINS),
      });
      res.end('Unauthorized');
      return;
    }
    return serveStatic(req, url.pathname, res);
  }

  res.writeHead(405, buildSecurityHeaders(req, ALLOWED_ORIGINS));
  res.end('Method Not Allowed');
});

server.listen(PORT, HOST, () => {
  const primary = mapManager.getPrimaryMap();
  log.info(null, 'Server listening', { host: HOST, port: PORT, devOpenAuth: DEV_OPEN_AUTH });
  log.info(null, 'Loaded primary route', {
    route: primary.name,
    totalKm: (primary.totalMeters / 1000).toFixed(2),
    waypoints: primary.points.length,
    openMaps: mapManager.getOpenMaps().length,
  });
  if (DEV_OPEN_AUTH) {
    log.warn(null, 'DEV_OPEN_AUTH is enabled (local development only — login bypassed)');
  } else {
    if (!APP_API_TOKEN) log.warn(null, 'APP_API_TOKEN is not set; mobile app API calls will be rejected');
    if (!ADMIN_PASSWORD) log.warn(null, 'ADMIN_PASSWORD is not set; web login disabled');
  }
});
