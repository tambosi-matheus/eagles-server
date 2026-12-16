import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_COLORS = ['#ff4d00', '#38bdf8', '#22c55e', '#a855f7', '#f43f5e', '#eab308'];
const ADMIN_EMAILS = new Set(
  (process.env.ADMIN_EMAILS || 'tambosi.matheus@gmail.com')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);

function isAdminEmail(value) {
  return ADMIN_EMAILS.has(String(value || '').trim().toLowerCase());
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!password || !stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

/**
 * File-backed user & personal device registry.
 * Every user (admin or normal runner) can register X devices and manage their shown names.
 */
export class UserManager {
  constructor({ storeFile }) {
    this.storeFile = storeFile;
    this.users = new Map(); // userId -> user record
    this._load();
  }

  _load() {
    if (!this.storeFile || !fs.existsSync(this.storeFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.storeFile, 'utf8'));
      const list = Array.isArray(raw.users) ? raw.users : [];
      for (const u of list) {
        if (u && u.id) {
          const promoted =
            isAdminEmail(u.email) || isAdminEmail(u.username) ? 'admin' : u.role;
          this.users.set(u.id, {
            ...u,
            role: promoted,
            devices: Array.isArray(u.devices) ? u.devices : [],
          });
        }
      }
    } catch {
      // Start fresh if file is corrupt
    }
  }

  _save() {
    if (!this.storeFile) return;
    fs.mkdirSync(path.dirname(this.storeFile), { recursive: true });
    fs.writeFileSync(
      this.storeFile,
      JSON.stringify({ users: Array.from(this.users.values()) }, null, 2),
      'utf8'
    );
  }

  _toPublicUser(u) {
    if (!u) return null;
    return {
      id: u.id,
      username: u.username,
      email: u.email || u.username,
      displayName: u.displayName,
      birthDate: u.birthDate || '',
      role: u.role,
      active: u.active !== false,
      devices: u.devices.map((d) => ({ ...d })),
      createdAt: u.createdAt,
    };
  }

  findByUsername(username) {
    const needle = String(username || '').trim().toLowerCase();
    if (!needle) return null;
    for (const u of this.users.values()) {
      if (u.username.toLowerCase() === needle) return u;
    }
    return null;
  }

  getUser(userId) {
    return this._toPublicUser(this.users.get(userId));
  }

  listUsers() {
    return Array.from(this.users.values())
      .map((u) => this._toPublicUser(u))
      .sort((a, b) => String(a.displayName || a.username).localeCompare(String(b.displayName || b.username)));
  }

  /**
   * Ensure a virtual/admin user record exists (e.g. when logging in via ADMIN_PASSWORD or passkey).
   */
  ensureAdminUser({ id = 'admin', username = 'admin', displayName = 'Club Admin' } = {}) {
    let existing = this.users.get(id);
    if (!existing) {
      existing = {
        id,
        username,
        displayName,
        role: 'admin',
        passwordHash: null,
        devices: [],
        createdAt: Date.now(),
      };
      this.users.set(id, existing);
      this._save();
    }
    return this._toPublicUser(existing);
  }

  register({ username, password, displayName, role = 'user' }) {
    const cleanUser = String(username || '').trim().toLowerCase();
    const cleanName = String(displayName || username || '').trim();
    if (!cleanUser || cleanUser.length < 2 || cleanUser.length > 60) {
      throw new Error('Username or email must be between 2 and 60 characters.');
    }
    if (!password || String(password).length < 4) {
      throw new Error('Password must be at least 4 characters.');
    }
    if (this.findByUsername(cleanUser)) {
      throw new Error('An account with that username/email already exists.');
    }

    const id = `usr-${crypto.randomBytes(6).toString('hex')}`;
    const user = {
      id,
      username: cleanUser,
      email: cleanUser,
      displayName: cleanName.slice(0, 60) || cleanUser,
      role: role === 'admin' || isAdminEmail(cleanUser) ? 'admin' : 'user',
      active: true,
      passwordHash: hashPassword(String(password)),
      devices: [],
      createdAt: Date.now(),
    };
    this.users.set(id, user);
    this._save();
    return this._toPublicUser(user);
  }

  authenticate(username, password) {
    const user = this.findByUsername(username);
    if (!user || !user.passwordHash) return null;
    if (user.active === false) return null;
    if (!verifyPassword(String(password || ''), user.passwordHash)) return null;
    return this._toPublicUser(user);
  }

  setUserActive(userId, active) {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found.');
    if (user.role === 'admin' && !active) {
      throw new Error('Cannot deactivate an admin user.');
    }
    user.active = Boolean(active);
    this._save();
    return this._toPublicUser(user);
  }

  updateProfile(userId, { displayName, birthDate } = {}) {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found.');
    const clean = String(displayName || '').trim();
    if (!clean || clean.length > 60) {
      throw new Error('Display name must be between 1 and 60 characters.');
    }
    user.displayName = clean;
    if (birthDate !== undefined) {
      user.birthDate = String(birthDate || '').trim().slice(0, 20);
    }
    this._save();
    return this._toPublicUser(user);
  }

  addDevice(userId, { deviceId, label, shownName, bib = '', color } = {}) {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found.');

    const cleanLabel = String(label || 'My Phone').trim().slice(0, 60);
    const cleanShown = String(shownName || user.displayName || cleanLabel).trim().slice(0, 60);
    const id =
      deviceId && String(deviceId).trim()
        ? String(deviceId).trim().slice(0, 64)
        : `dev-${crypto.randomBytes(5).toString('hex')}`;

    const existing = user.devices.find((d) => d.deviceId === id);
    if (existing) {
      existing.label = cleanLabel || existing.label;
      existing.shownName = cleanShown || existing.shownName;
      existing.bib = String(bib || '').trim().slice(0, 16);
      if (color) existing.color = String(color).trim();
      this._save();
      return { ...existing };
    }

    const device = {
      deviceId: id,
      label: cleanLabel || 'My Phone',
      shownName: cleanShown || user.displayName,
      bib: String(bib || '').trim().slice(0, 16),
      color:
        typeof color === 'string' && color.trim()
          ? color.trim()
          : DEFAULT_COLORS[user.devices.length % DEFAULT_COLORS.length],
      createdAt: Date.now(),
    };
    user.devices.push(device);
    this._save();
    return { ...device };
  }

  updateDevice(userId, deviceId, { label, shownName, bib, color } = {}) {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found.');
    const device = user.devices.find((d) => d.deviceId === deviceId);
    if (!device) throw new Error('Device not found.');

    if (label !== undefined && String(label).trim()) {
      device.label = String(label).trim().slice(0, 60);
    }
    if (shownName !== undefined && String(shownName).trim()) {
      device.shownName = String(shownName).trim().slice(0, 60);
    }
    if (bib !== undefined) {
      device.bib = String(bib).trim().slice(0, 16);
    }
    if (color !== undefined && String(color).trim()) {
      device.color = String(color).trim();
    }
    this._save();
    return { ...device };
  }

  removeDevice(userId, deviceId) {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found.');
    const before = user.devices.length;
    user.devices = user.devices.filter((d) => d.deviceId !== deviceId);
    if (user.devices.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  listDevices(userId) {
    const user = this.users.get(userId);
    return user ? user.devices.map((d) => ({ ...d })) : [];
  }

  findDeviceOwner(deviceId) {
    for (const user of this.users.values()) {
      const dev = user.devices.find((d) => d.deviceId === deviceId);
      if (dev) return { user: this._toPublicUser(user), device: { ...dev } };
    }
    return null;
  }
}
