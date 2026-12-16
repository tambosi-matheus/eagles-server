import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from './db.js';
import { MapManager } from './maps.js';
import { InviteManager, sendInviteEmail } from './invites.js';
import { PasskeyManager } from './passkeys.js';
import { RunManager } from './runs.js';
import { RunnerStore } from './store.js';
import { TrainingManager } from './trainings.js';
import { UserManager } from './users.js';
import { createLogger } from './logger.js';
import {
  buildClearSessionCookie,
  buildSecurityHeaders,
  buildSessionCookie,
  createRateLimiter,
  createSessionToken,
  getClientIp,
  getSessionFromRequest,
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
const STATE_DIR = process.env.STATE_DIR || path.resolve(__dirname, '../state');
const DATABASE_URL = process.env.DATABASE_URL || '';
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
    : 'eagles-local-dev-session-secret');
const ALLOWED_ORIGINS = (
  process.env.ALLOWED_ORIGINS ||
  'https://eaglesraceclub.com,https://www.eaglesraceclub.com,https://admin.eaglesraceclub.com,https://eaglesrunclub.com,https://www.eaglesrunclub.com,https://eagles.boomhut.dev,http://localhost:3000'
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

const db = new Database(DATABASE_URL);
const mapManager = new MapManager({
  mapsDir: MAPS_DIR,
  defaultRouteFile: ROUTE_FILE,
  seedRouteFiles: SEED_ROUTE_FILES,
});
const userManager = new UserManager({
  storeFile: path.join(STATE_DIR, 'users.json'),
  db,
});
const runManager = new RunManager({
  storeFile: path.join(STATE_DIR, 'runs.json'),
  mapManager,
  db,
});
const trainingManager = new TrainingManager({
  storeFile: path.join(STATE_DIR, 'trainings.json'),
});
const inviteManager = new InviteManager({
  storeFile: path.join(STATE_DIR, 'invites.json'),
});
const store = new RunnerStore(mapManager);
const passkeys = new PasskeyManager({
  storeFile: PASSKEY_STORE_FILE,
  rpName: 'Eagles Run Club Admin',
  rpID: WEBAUTHN_RP_ID,
  expectedOrigins: WEBAUTHN_ORIGIN,
});

const apiLimiter = createRateLimiter({ windowMs: 60_000, max: 300 });
const loginLimiter = createRateLimiter({ windowMs: 15 * 60_000, max: 20 });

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
  } else if (safePath === '/runs' || safePath === '/runs/' || safePath.startsWith('/join/')) {
    safePath = '/runs.html';
  } else if (safePath === '/devices' || safePath === '/devices/') {
    safePath = '/devices.html';
  } else if (safePath === '/profile' || safePath === '/profile/') {
    safePath = '/profile.html';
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

function getCurrentUser(req) {
  const session = getSessionFromRequest(req, SESSION_SECRET);
  if (session) {
    if (session.userId) {
      const found = userManager.getUser(session.userId);
      if (found) return found;
    }
    // Legacy admin session cookie without userId
    if (!session.role || session.role === 'admin') {
      return userManager.ensureAdminUser();
    }
  }
  if (DEV_OPEN_AUTH) {
    return userManager.ensureAdminUser();
  }
  return null;
}

function isApiKeyAuthed(req) {
  return verifyApiKey(req, API_KEY);
}

function isSessionAuthed(req) {
  return getCurrentUser(req) !== null;
}

function isAdminUser(req) {
  if (isApiKeyAuthed(req)) return true;
  const user = getCurrentUser(req);
  return Boolean(user && user.role === 'admin');
}

function isAppAuthed(req, pathname) {
  return verifyAppRequest(req, pathname, { appToken: APP_API_TOKEN }).ok;
}

function canReadAppApi(req, pathname) {
  return isAppAuthed(req, pathname) || isSessionAuthed(req) || isApiKeyAuthed(req);
}

function issueUserCookie(req, user) {
  const token = createSessionToken(SESSION_SECRET, {
    claims: {
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
    },
  });
  return buildSessionCookie(token, { secure: isHttpsRequest(req) });
}

function isPublicLandingHost(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(':')[0]
    .trim()
    .toLowerCase();
  return host === 'eaglesraceclub.com' || host === 'www.eaglesraceclub.com';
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

  // Public landing page for root domain (eaglesraceclub.com / www.eaglesraceclub.com)
  if (req.method === 'GET' && url.pathname === '/' && isPublicLandingHost(req)) {
    return serveStatic(req, '/landing.html', res);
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

  // Current authenticated user profile & role
  if (req.method === 'GET' && url.pathname === '/api/me') {
    const user = getCurrentUser(req);
    if (!user) {
      return sendJson(req, res, 401, { authenticated: false, user: null });
    }
    return sendJson(req, res, 200, { authenticated: true, user });
  }

  // Update current user profile (display name)
  if (req.method === 'POST' && url.pathname === '/api/me') {
    const user = getCurrentUser(req);
    if (!user) return sendJson(req, res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJsonBody(req);
      const updated = userManager.updateProfile(user.id, {
        displayName: body.displayName,
        birthDate: body.birthDate,
      });
      return sendJson(
        req,
        res,
        200,
        { ok: true, user: updated },
        { 'Set-Cookie': issueUserCookie(req, updated) }
      );
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Change current user's password
  if (req.method === 'POST' && url.pathname === '/api/me/password') {
    const user = getCurrentUser(req);
    if (!user) return sendJson(req, res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJsonBody(req);
      userManager.changePassword(user.id, {
        currentPassword: body.currentPassword,
        newPassword: body.newPassword,
      });
      return sendJson(req, res, 200, { ok: true });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Register a normal runner account
  if (req.method === 'POST' && url.pathname === '/api/auth/register') {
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
      const invite = inviteManager.validateInvite(body.inviteCode);
      const user = userManager.register({
        username: invite.email,
        password: body.password,
        displayName: body.displayName,
        role: 'user',
      });
      inviteManager.markUsed(invite.code, user.id);
      return sendJson(
        req,
        res,
        201,
        { ok: true, user },
        { 'Set-Cookie': issueUserCookie(req, user) }
      );
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Invites: validate an invite code (public, used by login/signup flow)
  if (req.method === 'GET' && url.pathname.startsWith('/api/invites/')) {
    const code = decodeURIComponent(url.pathname.slice('/api/invites/'.length));
    try {
      const invite = inviteManager.validateInvite(code);
      return sendJson(req, res, 200, { valid: true, code: invite.code, email: invite.email });
    } catch (err) {
      return sendJson(req, res, 400, { valid: false, error: err.message });
    }
  }

  // Invites: admin list all invites
  if (req.method === 'GET' && url.pathname === '/api/invites') {
    if (!isAdminRequest(req)) {
      return sendJson(req, res, 403, { error: 'Admin access required' });
    }
    return sendJson(req, res, 200, { invites: inviteManager.listInvites() });
  }

  // Invites: admin create and send member invite by email
  if (req.method === 'POST' && url.pathname === '/api/invites') {
    if (!isAdminRequest(req)) {
      return sendJson(req, res, 403, { error: 'Admin access required' });
    }
    const admin = getCurrentUser(req);
    try {
      const body = await readJsonBody(req);
      const { invite } = inviteManager.createInvite(body.email, admin?.id || 'admin');
      const delivery = await sendInviteEmail(invite);
      log.info('inviteCreated', {
        email: invite.email,
        code: invite.code,
        emailSent: delivery.sent,
      });
      return sendJson(req, res, 201, {
        ok: true,
        invite,
        emailSent: delivery.sent,
        emailNote: delivery.reason || null,
      });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Web session login (supports normal user username+password OR ADM password)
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
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';

      // 1. Check ADM access code (when username is omitted or 'admin')
      if ((!username || username.toLowerCase() === 'admin') && ADMIN_PASSWORD && timingSafeEqualStr(password, ADMIN_PASSWORD)) {
        const admin = userManager.ensureAdminUser();
        return sendJson(
          req,
          res,
          200,
          { ok: true, user: admin },
          { 'Set-Cookie': issueUserCookie(req, admin) }
        );
      }

      // 2. Check registered normal user credentials
      if (username) {
        const user = userManager.authenticate(username, password);
        if (user) {
          return sendJson(
            req,
            res,
            200,
            { ok: true, user },
            { 'Set-Cookie': issueUserCookie(req, user) }
          );
        }
      }

      return sendJson(req, res, 401, { error: 'Invalid credentials.' });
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
      return sendJson(req, res, 429, { error: 'Too many attempts.' }, { 'Retry-After': String(limit.retryAfterSeconds) });
    }
    try {
      const body = await readJsonBody(req);
      const setupToken = typeof body.setupToken === 'string' ? body.setupToken : '';
      const canEnroll =
        isAdminUser(req) ||
        (Boolean(ADMIN_SETUP_TOKEN) && timingSafeEqualStr(setupToken, ADMIN_SETUP_TOKEN));
      if (!canEnroll) {
        return sendJson(req, res, 401, { error: 'Admin session or setup token required.' });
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
      return sendJson(req, res, 429, { error: 'Too many attempts.' }, { 'Retry-After': String(limit.retryAfterSeconds) });
    }
    try {
      const body = await readJsonBody(req);
      const setupToken = typeof body.setupToken === 'string' ? body.setupToken : '';
      const canEnroll =
        isAdminUser(req) ||
        (Boolean(ADMIN_SETUP_TOKEN) && timingSafeEqualStr(setupToken, ADMIN_SETUP_TOKEN));
      if (!canEnroll) {
        return sendJson(req, res, 401, { error: 'Admin session or setup token required.' });
      }
      const saved = await passkeys.verifyRegistration(req, {
        challengeId: body.challengeId,
        response: body.response,
        label: body.label,
      });
      const admin = userManager.ensureAdminUser();
      return sendJson(
        req,
        res,
        200,
        { ok: true, passkey: saved, user: admin },
        { 'Set-Cookie': issueUserCookie(req, admin) }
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
      return sendJson(req, res, 429, { error: 'Too many sign-in attempts.' }, { 'Retry-After': String(limit.retryAfterSeconds) });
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
      return sendJson(req, res, 429, { error: 'Too many sign-in attempts.' }, { 'Retry-After': String(limit.retryAfterSeconds) });
    }
    try {
      const body = await readJsonBody(req);
      const matched = await passkeys.verifyAuthentication(req, {
        challengeId: body.challengeId,
        response: body.response,
      });
      const admin = userManager.ensureAdminUser();
      return sendJson(
        req,
        res,
        200,
        { ok: true, passkey: matched, user: admin },
        { 'Set-Cookie': issueUserCookie(req, admin) }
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
      runCount: runManager.runs.size,
      database: db.ready ? 'postgresql' : 'json',
      routeSession: store.getRouteSession(),
    });
  }

  // Logged-in user's own devices (add X devices)
  if (req.method === 'GET' && url.pathname === '/api/my/devices') {
    const user = getCurrentUser(req);
    if (!user) return sendJson(req, res, 401, { error: 'Unauthorized' });
    return sendJson(req, res, 200, { devices: userManager.listDevices(user.id) });
  }

  if (req.method === 'POST' && url.pathname === '/api/my/devices') {
    const user = getCurrentUser(req);
    if (!user) return sendJson(req, res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJsonBody(req);
      const device = userManager.addDevice(user.id, {
        deviceId: body.deviceId,
        label: body.label,
        shownName: body.shownName,
        bib: body.bib,
        color: body.color,
        deviceType: body.deviceType,
        canShareLocation: body.canShareLocation,
      });
      return sendJson(req, res, 200, {
        ok: true,
        device,
        devices: userManager.listDevices(user.id),
      });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/my/devices/delete') {
    const user = getCurrentUser(req);
    if (!user) return sendJson(req, res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJsonBody(req);
      const removed = userManager.removeDevice(user.id, body.deviceId);
      if (body.deviceId) store.removeRunner(body.deviceId);
      return sendJson(req, res, 200, {
        ok: true,
        removed,
        devices: userManager.listDevices(user.id),
      });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Runs: list all runs + active banner runs
  if (req.method === 'GET' && url.pathname === '/api/runs') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    const user = getCurrentUser(req);
    const runs = runManager.listRuns(user?.id || null);
    return sendJson(req, res, 200, {
      activeRunId: runManager.activeRunId,
      runs,
      bannerRuns: runs.filter((r) => r.bannerActive && !r.subscribed),
      userRole: user?.role || 'user',
    });
  }

  // Runs: look up a run by QR invite code
  if (req.method === 'GET' && url.pathname.startsWith('/api/runs/code/')) {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    const user = getCurrentUser(req);
    const code = decodeURIComponent(url.pathname.slice('/api/runs/code/'.length));
    const run = runManager.findByInviteCode(code, user?.id || null);
    if (!run) return sendJson(req, res, 404, { error: 'Run invite code not found.' });
    return sendJson(req, res, 200, { run });
  }

  // Runs: ADM creates a new run (optionally uploading GPX/JSON track data in the same call)
  if (req.method === 'POST' && url.pathname === '/api/runs') {
    if (!isAdminUser(req)) {
      return sendJson(req, res, 403, { error: 'Admin (ADM) role required to create a run.' });
    }
    try {
      const body = await readJsonBody(req);
      let mapId = body.mapId || null;
      if (body.gpx || body.json) {
        const createdMap = mapManager.addMap({
          name: body.name,
          distanceLabel: body.distanceLabel,
          city: body.city,
          color: body.color,
          gpx: body.gpx,
          json: body.json,
          open: true,
          setPrimary: true,
        });
        mapId = createdMap.id;
      }
      const run = runManager.createRun({
        name: body.name,
        date: body.date,
        city: body.city,
        distanceLabel: body.distanceLabel,
        mapId,
        bannerActive: body.bannerActive !== false,
      });
      store.recomputeAll();
      return sendJson(req, res, 201, { ok: true, run, runs: runManager.listRuns(getCurrentUser(req)?.id) });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Runs: ADM selects active run
  if (req.method === 'POST' && url.pathname === '/api/runs/select') {
    if (!isAdminUser(req)) {
      return sendJson(req, res, 403, { error: 'Admin role required.' });
    }
    try {
      const body = await readJsonBody(req);
      const run = runManager.setActiveRun(body.runId);
      store.recomputeAll();
      return sendJson(req, res, 200, { ok: true, run, runs: runManager.listRuns(getCurrentUser(req)?.id) });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Runs: ADM toggles in-app banner for a run
  if (req.method === 'POST' && url.pathname === '/api/runs/banner') {
    if (!isAdminUser(req)) {
      return sendJson(req, res, 403, { error: 'Admin role required.' });
    }
    try {
      const body = await readJsonBody(req);
      const run = runManager.toggleBanner(body.runId, Boolean(body.bannerActive));
      return sendJson(req, res, 200, { ok: true, run, runs: runManager.listRuns(getCurrentUser(req)?.id) });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Runs: ADM deletes a run
  if (req.method === 'POST' && url.pathname === '/api/runs/delete') {
    if (!isAdminUser(req)) {
      return sendJson(req, res, 403, { error: 'Admin role required.' });
    }
    try {
      const body = await readJsonBody(req);
      runManager.deleteRun(body.runId);
      return sendJson(req, res, 200, { ok: true, runs: runManager.listRuns(getCurrentUser(req)?.id) });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Runs: Normal user (or ADM) subscribes to a run with chosen devices & shown name
  if (req.method === 'POST' && url.pathname === '/api/runs/subscribe') {
    const user = getCurrentUser(req);
    if (!user) return sendJson(req, res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJsonBody(req);
      const run = runManager.subscribeUser(body.runId, user.id, {
        shownName: body.shownName || user.displayName,
        bib: body.bib,
        color: body.color,
        deviceIds: body.deviceIds,
      });
      // Update shown name on any already-live runners belonging to this subscription
      for (const devId of run.mySubscription?.deviceIds || []) {
        if (store.runners.has(devId)) {
          store.renameRunner(devId, run.mySubscription.shownName);
        }
      }
      store.recomputeAll();
      return sendJson(req, res, 200, { ok: true, run, runs: runManager.listRuns(user.id) });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Runs: Unsubscribe from a run
  if (req.method === 'POST' && url.pathname === '/api/runs/unsubscribe') {
    const user = getCurrentUser(req);
    if (!user) return sendJson(req, res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJsonBody(req);
      const run = runManager.unsubscribeUser(body.runId, user.id);
      return sendJson(req, res, 200, { ok: true, run, runs: runManager.listRuns(user.id) });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Admin: list all registered users (for assigning/editing training plans & member management)
  if (req.method === 'GET' && url.pathname === '/api/users') {
    if (!isAdminRequest(req)) {
      return sendJson(req, res, 403, { error: 'Admin access required' });
    }
    return sendJson(req, res, 200, { users: userManager.listUsers() });
  }

  // Admin: activate or deactivate a non-admin user
  if (req.method === 'POST' && url.pathname === '/api/users/status') {
    if (!isAdminRequest(req)) {
      return sendJson(req, res, 403, { error: 'Admin access required' });
    }
    try {
      const body = await readJsonBody(req);
      const updated = userManager.setUserActive(body.userId, body.active);
      return sendJson(req, res, 200, {
        ok: true,
        user: updated,
        users: userManager.listUsers(),
      });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Trainings: get training plan (own plan for users; optional ?userId= for admins)
  if (req.method === 'GET' && url.pathname === '/api/trainings') {
    const user = getCurrentUser(req);
    if (!user) return sendJson(req, res, 401, { error: 'Unauthorized' });
    const requestedUserId = url.searchParams.get('userId');
    const targetUserId =
      requestedUserId && isAdminRequest(req) ? requestedUserId : user.id;
    return sendJson(req, res, 200, {
      plan: trainingManager.getPlan(targetUserId),
    });
  }

  // Trainings: admin update plan goal / weekly target for a user
  if (req.method === 'POST' && url.pathname === '/api/trainings/plan') {
    if (!isAdminRequest(req)) {
      return sendJson(req, res, 403, { error: 'Admin access required' });
    }
    const current = getCurrentUser(req);
    try {
      const body = await readJsonBody(req);
      const targetUserId = body.userId || current?.id;
      const plan = trainingManager.upsertPlan(targetUserId, {
        goal: body.goal,
        weeklyTargetKm: body.weeklyTargetKm,
      });
      return sendJson(req, res, 200, { ok: true, plan });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Trainings: admin add or edit a workout in a user's plan
  if (req.method === 'POST' && url.pathname === '/api/trainings/workout') {
    if (!isAdminRequest(req)) {
      return sendJson(req, res, 403, { error: 'Admin access required' });
    }
    const current = getCurrentUser(req);
    try {
      const body = await readJsonBody(req);
      const targetUserId = body.userId || current?.id;
      const result = trainingManager.upsertWorkout(targetUserId, {
        weekId: body.weekId,
        weekNumber: body.weekNumber,
        weekTitle: body.weekTitle,
        weekStartDate: body.weekStartDate,
        workout: body.workout,
      });
      return sendJson(req, res, 200, { ok: true, ...result });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Trainings: admin delete a workout from a user's plan
  if (req.method === 'POST' && url.pathname === '/api/trainings/workout/delete') {
    if (!isAdminRequest(req)) {
      return sendJson(req, res, 403, { error: 'Admin access required' });
    }
    const current = getCurrentUser(req);
    try {
      const body = await readJsonBody(req);
      const targetUserId = body.userId || current?.id;
      const result = trainingManager.deleteWorkout(targetUserId, {
        weekId: body.weekId,
        workoutId: body.workoutId,
      });
      return sendJson(req, res, 200, { ok: true, ...result });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Trainings: mark workout completed/uncompleted (runner for self, or admin for any user)
  if (req.method === 'POST' && url.pathname === '/api/trainings/workout/complete') {
    const user = getCurrentUser(req);
    if (!user) return sendJson(req, res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJsonBody(req);
      const targetUserId =
        body.userId && isAdminRequest(req) ? body.userId : user.id;
      const result = trainingManager.toggleWorkoutCompleted(targetUserId, {
        weekId: body.weekId,
        workoutId: body.workoutId,
        completed: body.completed,
        notes: body.notes,
      });
      return sendJson(req, res, 200, { ok: true, ...result });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Full marathon route geometry + all open maps
  if (req.method === 'GET' && url.pathname === '/api/route') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    return sendJson(req, res, 200, mapManager.getPublicRoutePayload());
  }

  // Map management: list all maps
  if (req.method === 'GET' && url.pathname === '/api/maps') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    return sendJson(req, res, 200, {
      ...mapManager.getState(),
      knownDevices: store.listKnownDevices(),
    });
  }

  // Map management: add a new map (ADM only)
  if (req.method === 'POST' && url.pathname === '/api/maps') {
    if (!isAdminUser(req)) {
      return sendJson(req, res, 403, { error: 'Admin role required.' });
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

  if (req.method === 'POST' && url.pathname === '/api/maps/select') {
    if (!isAdminUser(req)) return sendJson(req, res, 403, { error: 'Admin role required.' });
    try {
      const body = await readJsonBody(req);
      const state = mapManager.setPrimaryMap(body.mapId);
      store.recomputeAll();
      return sendJson(req, res, 200, { ok: true, ...state });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/maps/open') {
    if (!isAdminUser(req)) return sendJson(req, res, 403, { error: 'Admin role required.' });
    try {
      const body = await readJsonBody(req);
      const state = mapManager.setMapOpen(body.mapId, Boolean(body.open));
      store.recomputeAll();
      return sendJson(req, res, 200, { ok: true, ...state });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/maps/assign') {
    if (!isSessionAuthed(req)) return sendJson(req, res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJsonBody(req);
      const state = mapManager.assignDevice(body.runnerId, body.mapId || null);
      store.recomputeAll();
      return sendJson(req, res, 200, { ok: true, ...state });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/maps/delete') {
    if (!isAdminUser(req)) return sendJson(req, res, 403, { error: 'Admin role required.' });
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

  if (req.method === 'POST' && url.pathname === '/api/runners/rename') {
    if (!isSessionAuthed(req)) return sendJson(req, res, 401, { error: 'Unauthorized' });
    try {
      const body = await readJsonBody(req);
      const updated = store.renameRunner(body.runnerId, body.name);
      return sendJson(req, res, 200, { ok: true, runner: updated, runners: store.listKnownDevices() });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/runners/remove') {
    if (!isAdminUser(req)) return sendJson(req, res, 403, { error: 'Admin role required.' });
    try {
      const body = await readJsonBody(req);
      const removed = store.removeRunner(body.runnerId);
      return sendJson(req, res, 200, { ok: true, removed, runners: store.listKnownDevices() });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Begin / End Route Tracking session (ADM only)
  if (req.method === 'POST' && url.pathname === '/api/tracking') {
    if (!isAdminUser(req)) {
      return sendJson(req, res, 403, { error: 'Admin role required.' });
    }
    try {
      const body = await readJsonBody(req);
      const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
      if (action !== 'start' && action !== 'stop') {
        return sendJson(req, res, 400, { error: 'Invalid action: expected "start" or "stop".' });
      }
      const routeSession =
        action === 'start' ? store.startRouteTracking(Date.now()) : store.stopRouteTracking();
      return sendJson(req, res, 200, { ok: true, routeSession, runners: store.listKnownDevices() });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Ingest runner location pings from mobile device GPS
  if (req.method === 'POST' && url.pathname === '/api/locations') {
    if (!canReadAppApi(req, url.pathname)) {
      return sendJson(req, res, 401, { error: 'Unauthorized' });
    }
    try {
      const body = await readJsonBody(req);
      const pings = Array.isArray(body) ? body : Array.isArray(body.pings) ? body.pings : [body];
      const results = pings.map((p) => {
        // Enrich with the user's chosen subscription shownName / bib / color if subscribed
        const subMatch = p?.runnerId ? runManager.findSubscriptionForDevice(p.runnerId) : null;
        if (subMatch) {
          return store.ingestPing({
            ...p,
            name: subMatch.subscription.shownName || p.name,
            bib: subMatch.subscription.bib || p.bib || '',
            color: subMatch.subscription.color || p.color,
          });
        }
        return store.ingestPing(p);
      });
      return sendJson(req, res, 200, { accepted: results.length, runners: results });
    } catch (err) {
      return sendJson(req, res, 400, { error: err.message });
    }
  }

  // Protected web UI (/, /runs, /join/:code, /devices, /map)
  if (req.method === 'GET') {
    if (!isSessionAuthed(req)) {
      const isPage =
        url.pathname === '/' ||
        url.pathname === '/runs' ||
        url.pathname === '/runs/' ||
        url.pathname.startsWith('/join/') ||
        url.pathname === '/devices' ||
        url.pathname === '/devices/' ||
        url.pathname === '/profile' ||
        url.pathname === '/profile/' ||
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

async function start() {
  if (db.enabled) {
    await db.init();
    await userManager.init();
    await runManager.init();
  }

  server.listen(PORT, HOST, () => {
    const primary = mapManager.getPrimaryMap();
    log.info(null, 'Server listening', {
      host: HOST,
      port: PORT,
      devOpenAuth: DEV_OPEN_AUTH,
      database: db.ready ? 'postgresql' : 'json',
    });
    log.info(null, 'Loaded primary route', {
      route: primary.name,
      totalKm: (primary.totalMeters / 1000).toFixed(2),
      waypoints: primary.points.length,
      runs: runManager.runs.size,
    });
    if (DEV_OPEN_AUTH) {
      log.warn(null, 'DEV_OPEN_AUTH is enabled (local development only — auto-signed in as ADM)');
    }
  });
}

start().catch((err) => {
  log.error(null, 'Fatal startup error', { error: err.message });
  process.exit(1);
});
