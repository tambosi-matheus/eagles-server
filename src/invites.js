import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const INVITE_PREFIX = 'EAGLES-';

function makeRawInviteDigits() {
  return String(crypto.randomInt(10000, 100000)); // 5 random digits
}

function stripInvitePrefix(code) {
  const clean = String(code || '').trim().toUpperCase();
  return clean.startsWith(INVITE_PREFIX) ? clean.slice(INVITE_PREFIX.length) : clean;
}

function formatInviteCode(raw) {
  return `${INVITE_PREFIX}${raw}`;
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/**
 * File-backed member invitation manager.
 * Admins invite new members by email; invited users redeem the invite code/link to create an account.
 */
export class InviteManager {
  constructor({ storeFile, db = null, appScheme = 'eagles', webBaseUrl = 'https://eaglesraceclub.com' }) {
    this.storeFile = storeFile;
    this.db = db;
    this.appScheme = appScheme;
    this.webBaseUrl = webBaseUrl.replace(/\/$/, '');
    this.invites = new Map(); // rawCode -> invite
    if (!this.db?.enabled) {
      this._load();
    }
  }

  async init() {
    if (!this.db?.enabled) return;
    const { rows } = await this.db.query(
      'SELECT code, email, created_by, created_at, expires_at, used_at, used_by FROM member_invites'
    );
    this.invites.clear();
    for (const r of rows) {
      const raw = stripInvitePrefix(r.code);
      if (raw) {
        this.invites.set(raw, {
          rawCode: raw,
          email: r.email,
          createdBy: r.created_by,
          createdAt: Number(r.created_at),
          expiresAt: Number(r.expires_at),
          usedAt: r.used_at != null ? Number(r.used_at) : null,
          usedBy: r.used_by || null,
        });
      }
    }
  }

  _persistInvite(inv) {
    if (this.db?.enabled) {
      this.db.persist(
        'member_invites.upsert',
        `INSERT INTO member_invites (code, email, created_by, created_at, expires_at, used_at, used_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (code) DO UPDATE SET
           used_at = EXCLUDED.used_at,
           used_by = EXCLUDED.used_by`,
        [
          inv.rawCode,
          inv.email,
          inv.createdBy || 'admin',
          inv.createdAt,
          inv.expiresAt,
          inv.usedAt ?? null,
          inv.usedBy ?? null,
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
      const list = Array.isArray(raw.invites) ? raw.invites : [];
      for (const inv of list) {
        const raw = stripInvitePrefix(inv?.rawCode || inv?.code);
        if (inv && raw) {
          this.invites.set(raw, { ...inv, rawCode: raw });
        }
      }
    } catch {
      // Start fresh if corrupt
    }
  }

  _save() {
    if (!this.storeFile) return;
    fs.mkdirSync(path.dirname(this.storeFile), { recursive: true });
    // Persist only the raw random digits (no prefix) in the store
    const records = Array.from(this.invites.values()).map(({ code: _ignored, ...rest }) => rest);
    fs.writeFileSync(
      this.storeFile,
      JSON.stringify({ invites: records }, null, 2),
      'utf8'
    );
  }

  _toPublic(inv) {
    const code = formatInviteCode(inv.rawCode);
    return {
      ...inv,
      code,
      ...this.buildLinks(code),
    };
  }

  buildLinks(code) {
    return {
      appLink: `${this.appScheme}://invite?code=${encodeURIComponent(code)}`,
      webLink: `${this.webBaseUrl}/login?invite=${encodeURIComponent(code)}`,
    };
  }

  async _generateUniqueRawCode(maxAttempts = 5) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const rawCode = makeRawInviteDigits();
      if (this.invites.has(rawCode)) continue;
      if (this.db?.enabled) {
        const { rows } = await this.db.query(
          'SELECT 1 FROM member_invites WHERE code = $1 LIMIT 1',
          [rawCode]
        );
        if (rows.length > 0) continue;
      }
      return rawCode;
    }
    throw new Error('Could not generate a unique invite code. Please try again.');
  }

  async createInvite(email, createdBy = 'admin') {
    const cleanEmail = normalizeEmail(email);
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid email address.');
    }

    const now = Date.now();
    for (const existing of this.invites.values()) {
      if (
        normalizeEmail(existing.email) === cleanEmail &&
        !existing.usedAt &&
        (!existing.expiresAt || existing.expiresAt > now)
      ) {
        throw new Error('An active invite has already been sent to this email.');
      }
    }

    const rawCode = await this._generateUniqueRawCode(5);
    const invite = {
      rawCode,
      email: cleanEmail,
      createdBy,
      createdAt: now,
      expiresAt: now + INVITE_TTL_MS,
      usedAt: null,
      usedBy: null,
    };
    this.invites.set(rawCode, invite);
    this._persistInvite(invite);
    return {
      invite: this._toPublic(invite),
    };
  }

  validateInvite(code) {
    const raw = stripInvitePrefix(code);
    if (!raw) throw new Error('Invite code is required.');
    const inv = this.invites.get(raw);
    if (!inv) throw new Error('Invalid invite code.');
    if (inv.usedAt) throw new Error('This invite has already been used.');
    if (inv.expiresAt && Date.now() > inv.expiresAt) {
      throw new Error('This invite has expired.');
    }
    return this._toPublic(inv);
  }

  markUsed(code, userId) {
    const raw = stripInvitePrefix(code);
    const inv = this.invites.get(raw);
    if (!inv) return null;
    inv.usedAt = Date.now();
    inv.usedBy = userId;
    this._persistInvite(inv);
    return this._toPublic(inv);
  }

  listInvites() {
    return Array.from(this.invites.values())
      .map((inv) => this._toPublic(inv))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  deleteInvite(code) {
    const raw = stripInvitePrefix(code);
    const inv = this.invites.get(raw);
    if (!inv) return { deleted: false, invites: this.listInvites() };
    if (inv.usedAt) {
      throw new Error('Cannot delete an invite that has already been accepted.');
    }
    this.invites.delete(raw);
    if (this.db?.enabled) {
      this.db.persist('member_invites.delete', 'DELETE FROM member_invites WHERE code = $1', [raw]);
    } else {
      this._save();
    }
    return { deleted: true, invites: this.listInvites() };
  }
}

/**
 * Sends invite email via free SMTP (configured by default for Hostinger: smtp.hostinger.com).
 * Requires SMTP_PASS (and optionally SMTP_USER, SMTP_HOST, SMTP_PORT, SMTP_FROM).
 */
export async function sendInviteEmail({ email, code, appLink, webLink }) {
  const host = process.env.SMTP_HOST || 'smtp.hostinger.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER || 'contact@boomhut.dev';
  const pass = process.env.SMTP_PASS_BASE64
    ? Buffer.from(process.env.SMTP_PASS_BASE64, 'base64').toString('utf8')
    : process.env.SMTP_PASS || '';
  const from = process.env.SMTP_FROM || `Eagles Run Club <${user}>`;

  if (!pass) {
    return { sent: false, reason: 'SMTP_PASS not configured' };
  }

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });

    await transporter.sendMail({
      from,
      to: email,
      subject: 'You are invited to Eagles Run Club',
      text: `Welcome to Eagles Run Club!\n\nYour invite code: ${code}\nOpen in app: ${appLink}\nOpen on web: ${webLink}`,
      html: `
        <h2>Welcome to Eagles Run Club!</h2>
        <p>You have been invited to join the club.</p>
        <p><strong>Invite Code:</strong> <code>${code}</code></p>
        <p><a href="${appLink}">Open in Eagles App</a> &middot; <a href="${webLink}">Open on Web</a></p>
      `,
    });
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: err.message };
  }
}
