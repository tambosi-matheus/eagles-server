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
  constructor({ storeFile, appScheme = 'eagles', webBaseUrl = 'https://eaglesraceclub.com' }) {
    this.storeFile = storeFile;
    this.appScheme = appScheme;
    this.webBaseUrl = webBaseUrl.replace(/\/$/, '');
    this.invites = new Map(); // code -> invite
    this._load();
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

  createInvite(email, createdBy = 'admin') {
    const cleanEmail = normalizeEmail(email);
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid email address.');
    }

    const rawCode = makeRawInviteDigits();
    const now = Date.now();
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
    this._save();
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
    this._save();
    return this._toPublic(inv);
  }

  listInvites() {
    return Array.from(this.invites.values())
      .map((inv) => this._toPublic(inv))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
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
  const pass = process.env.SMTP_PASS || '';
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
