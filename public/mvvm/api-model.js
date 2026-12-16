/**
 * Model layer: API client and local device persistence.
 * Zero DOM dependencies — safe to import in browser or Node tests.
 */

const PHONE_ID_KEY = 'eagles_this_phone_device_id';
const PROFILE_STORAGE_KEY = 'eagles_runner_profile_v1';

async function requestJson(url, { method = 'GET', body } = {}) {
  const opts = { method, cache: 'no-store' };
  if (body !== undefined) {
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const ApiModel = {
  getMe: () => requestJson('/api/me'),
  updateMe: (payload) => requestJson('/api/me', { method: 'POST', body: payload }),
  login: (payload) => requestJson('/api/auth/login', { method: 'POST', body: payload }),
  register: (payload) => requestJson('/api/auth/register', { method: 'POST', body: payload }),
  logout: () => requestJson('/api/auth/logout', { method: 'POST' }),
  getPasskeyStatus: () => requestJson('/api/auth/passkey/status'),

  // User devices
  getMyDevices: () => requestJson('/api/my/devices'),
  saveMyDevice: (device) => requestJson('/api/my/devices', { method: 'POST', body: device }),
  deleteMyDevice: (deviceId) =>
    requestJson('/api/my/devices/delete', { method: 'POST', body: { deviceId } }),

  // Runs & subscriptions
  getRuns: () => requestJson('/api/runs'),
  getRunByCode: (code) => requestJson(`/api/runs/code/${encodeURIComponent(code)}`),
  createRun: (payload) => requestJson('/api/runs', { method: 'POST', body: payload }),
  selectRun: (runId) => requestJson('/api/runs/select', { method: 'POST', body: { runId } }),
  toggleRunBanner: (runId, bannerActive) =>
    requestJson('/api/runs/banner', { method: 'POST', body: { runId, bannerActive } }),
  subscribeRun: (payload) => requestJson('/api/runs/subscribe', { method: 'POST', body: payload }),
  unsubscribeRun: (runId) =>
    requestJson('/api/runs/unsubscribe', { method: 'POST', body: { runId } }),

  // Maps, routes, live tracking
  getMaps: () => requestJson('/api/maps'),
  getRoute: () => requestJson('/api/route'),
  getRunners: () => requestJson('/api/runners'),
  setTracking: (action) => requestJson('/api/tracking', { method: 'POST', body: { action } }),
  sendLocation: (ping) => requestJson('/api/locations', { method: 'POST', body: ping }),
};

export const LocalDeviceStore = {
  getPhoneDeviceId() {
    if (typeof localStorage === 'undefined') return 'mob-test';
    let id = localStorage.getItem(PHONE_ID_KEY);
    if (!id) {
      id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `mob-${crypto.randomUUID().slice(0, 8)}`
          : `mob-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(PHONE_ID_KEY, id);
    }
    return id;
  },

  peekPhoneDeviceId() {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(PHONE_ID_KEY);
  },

  loadProfile() {
    const phoneId = this.getPhoneDeviceId();
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            return { runnerId: phoneId, name: '', bib: '', color: '#ff4d00', ...parsed, runnerId: phoneId };
          }
        }
      } catch {
        // Ignore storage errors
      }
    }
    return { runnerId: phoneId, name: '', bib: '', color: '#ff4d00' };
  },

  saveProfile(profile) {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    } catch {
      // Ignore storage errors
    }
  },
};
