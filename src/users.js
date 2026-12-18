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
  constructor({ storeFile, db = null }) {
    this.storeFile = storeFile;
    this.db = db;
    this.users = new Map(); // userId -> user record
    if (!this.db?.enabled) {
      this._load();
    }
  }

  async init() {
    if (!this.db?.enabled) return;
    const { rows: userRows } = await this.db.query(
      'SELECT id, username, display_name, role, password_hash, photo_url, lucky_number, created_at FROM users'
    );
    const { rows: devRows } = await this.db.query(
      'SELECT device_id, user_id, label, shown_name, color, device_type, can_share_location, created_at FROM user_devices ORDER BY created_at ASC'
    );
    this.users.clear();
    for (const r of userRows) {
      this.users.set(r.id, {
        id: r.id,
        username: r.username,
        email: r.username,
        displayName: r.display_name,
        role: r.role,
        active: true,
        passwordHash: r.password_hash,
        photoUrl: r.photo_url || '',
        luckyNumber: r.lucky_number || '',
        devices: [],
        createdAt: Number(r.created_at),
      });
    }
    for (const d of devRows) {
      const owner = this.users.get(d.user_id);
      if (owner) {
        owner.devices.push({
          deviceId: d.device_id,
          label: d.label,
          shownName: d.shown_name,
          color: d.color || '#ff4d00',
          deviceType: d.device_type || 'phone',
          canShareLocation: d.can_share_location !== false,
          createdAt: Number(d.created_at),
        });
      }
    }
  }

  _persistUser(u) {
    if (this.db?.enabled) {
      this.db.persist(
        'users.upsert',
        `INSERT INTO users (id, username, display_name, role, password_hash, photo_url, lucky_number, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET
           username = EXCLUDED.username,
           display_name = EXCLUDED.display_name,
           role = EXCLUDED.role,
           password_hash = EXCLUDED.password_hash,
           photo_url = EXCLUDED.photo_url,
           lucky_number = EXCLUDED.lucky_number`,
        [
          u.id,
          u.username,
          u.displayName,
          u.role,
          u.passwordHash || null,
          u.photoUrl || '',
          u.luckyNumber || '',
          u.createdAt,
        ]
      );
    } else {
      this._save();
    }
  }

  _persistDevice(userId, d) {
    if (this.db?.enabled) {
      this.db.persist(
        'user_devices.upsert',
        `INSERT INTO user_devices (device_id, user_id, label, shown_name, color, device_type, can_share_location, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (device_id) DO UPDATE SET
           label = EXCLUDED.label,
           shown_name = EXCLUDED.shown_name,
           color = EXCLUDED.color,
           device_type = EXCLUDED.device_type,
           can_share_location = EXCLUDED.can_share_location`,
        [
          d.deviceId,
          userId,
          d.label,
          d.shownName,
          d.color,
          d.deviceType || 'phone',
          d.canShareLocation !== false,
          d.createdAt,
        ]
      );
    } else {
      this._save();
    }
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
      photoUrl: u.photoUrl || '',
      luckyNumber: u.luckyNumber || '',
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
      this._persistUser(existing);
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
    this._persistUser(user);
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
    this._persistUser(user);
    return this._toPublicUser(user);
  }

  updateProfile(userId, { displayName, birthDate, photoUrl, luckyNumber } = {}) {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found.');
    if (displayName !== undefined) {
      const clean = String(displayName || '').trim();
      if (!clean || clean.length > 60) {
        throw new Error('Display name must be between 1 and 60 characters.');
      }
      user.displayName = clean;
    }
    if (birthDate !== undefined) {
      user.birthDate = String(birthDate || '').trim().slice(0, 20);
    }
    if (photoUrl !== undefined) {
      const rawPhoto = String(photoUrl || '').trim();
      if (rawPhoto && !/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(rawPhoto) && !/^https?:\/\//i.test(rawPhoto)) {
        throw new Error('Invalid profile photo format.');
      }
      if (rawPhoto.length > 350000) {
        throw new Error('Profile photo is too large (max ~250 KB).');
      }
      user.photoUrl = rawPhoto;
    }
    if (luckyNumber !== undefined) {
      user.luckyNumber = String(luckyNumber || '').replace(/\D/g, '').slice(0, 4);
    }
    this._persistUser(user);
    return this._toPublicUser(user);
  }

  changePassword(userId, { currentPassword = '', newPassword = '' } = {}) {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found.');
    const next = String(newPassword || '');
    if (next.length < 4) {
      throw new Error('New password must be at least 4 characters.');
    }
    if (user.passwordHash && !verifyPassword(String(currentPassword || ''), user.passwordHash)) {
      throw new Error('Current password is incorrect.');
    }
    user.passwordHash = hashPassword(next);
    this._persistUser(user);
    return this._toPublicUser(user);
  }

  addDevice(userId, { deviceId, label, shownName, color, deviceType = 'phone', canShareLocation = true } = {}) {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found.');

    const cleanLabel = String(label || 'My Phone').trim().slice(0, 60);
    const cleanShown = String(shownName || user.displayName || cleanLabel).trim().slice(0, 60);
    const validType = ['phone', 'smartwatch', 'other'].includes(String(deviceType))
      ? String(deviceType)
      : 'phone';
    const canShare = canShareLocation !== false;
    const id =
      deviceId && String(deviceId).trim()
        ? String(deviceId).trim().slice(0, 64)
        : `dev-${crypto.randomBytes(5).toString('hex')}`;

    const existing = user.devices.find((d) => d.deviceId === id);
    if (existing) {
      existing.label = cleanLabel || existing.label;
      existing.shownName = cleanShown || existing.shownName;
      existing.deviceType = validType;
      existing.canShareLocation = canShare;
      if (color) existing.color = String(color).trim();
      this._persistDevice(userId, existing);
      return { ...existing };
    }

    const device = {
      deviceId: id,
      label: cleanLabel || 'My Phone',
      shownName: cleanShown || user.displayName,
      deviceType: validType,
      canShareLocation: canShare,
      color:
        typeof color === 'string' && color.trim()
          ? color.trim()
          : DEFAULT_COLORS[user.devices.length % DEFAULT_COLORS.length],
      createdAt: Date.now(),
    };
    user.devices.push(device);
    this._persistDevice(userId, device);
    return { ...device };
  }

  updateDevice(userId, deviceId, { label, shownName, color } = {}) {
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
    if (color !== undefined && String(color).trim()) {
      device.color = String(color).trim();
    }
    this._persistDevice(userId, device);
    return { ...device };
  }

  removeDevice(userId, deviceId) {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found.');
    const before = user.devices.length;
    user.devices = user.devices.filter((d) => d.deviceId !== deviceId);
    if (user.devices.length !== before) {
      if (this.db?.enabled) {
        this.db.persist('user_devices.delete', 'DELETE FROM user_devices WHERE device_id = $1 AND user_id = $2', [
          deviceId,
          userId,
        ]);
      } else {
        this._save();
      }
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
