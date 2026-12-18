import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InviteManager } from '../src/invites.js';

test('InviteManager creates, validates, redeems, and persists member invites', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eagles-invites-'));
  const storeFile = path.join(tmpDir, 'invites.json');

  const im = new InviteManager({ storeFile });
  const { invite } = await im.createInvite('Runner@Example.com', 'admin');
  assert.equal(invite.email, 'runner@example.com');
  assert.match(invite.code, /^EAGLES-\d{5}$/);
  assert.match(invite.rawCode, /^\d{5}$/);
  assert.ok(invite.appLink.includes(invite.code));

  const validated = im.validateInvite(invite.code.toLowerCase());
  assert.equal(validated.email, 'runner@example.com');

  im.markUsed(invite.code, 'user-123');
  assert.throws(() => im.validateInvite(invite.code), /already been used/i);

  const reloaded = new InviteManager({ storeFile });
  assert.equal(reloaded.listInvites().length, 1);
  assert.equal(reloaded.listInvites()[0].usedBy, 'user-123');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
