import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MapManager } from '../src/maps.js';
import { UserManager } from '../src/users.js';
import { RunManager } from '../src/runs.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('UserManager registers users, authenticates passwords, and manages multiple devices', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eagles-users-'));
  const storeFile = path.join(tmpDir, 'users.json');

  const users = new UserManager({ storeFile });
  const created = users.register({
    username: 'ana@eagles.run',
    password: 'secret123',
    displayName: 'Ana Silva',
  });
  assert.equal(created.role, 'user');
  assert.equal(created.displayName, 'Ana Silva');

  assert.ok(users.authenticate('ana@eagles.run', 'secret123'));
  assert.equal(users.authenticate('ana@eagles.run', 'wrong'), null);

  const d1 = users.addDevice(created.id, { label: 'POCO F5', shownName: 'Ana' });
  const d2 = users.addDevice(created.id, { label: 'Backup Phone', shownName: 'Ana Backup' });
  assert.equal(users.listDevices(created.id).length, 2);

  // Persists across reload
  const reloaded = new UserManager({ storeFile });
  assert.equal(reloaded.listDevices(created.id).length, 2);
  assert.equal(reloaded.removeDevice(created.id, d2.deviceId), true);
  assert.equal(reloaded.listDevices(created.id).length, 1);
  assert.equal(reloaded.listDevices(created.id)[0].deviceId, d1.deviceId);
});

test('RunManager creates runs with QR invite codes and subscribes users with chosen devices & shown name', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eagles-runs-'));
  const mapManager = new MapManager({
    mapsDir: path.join(tmpDir, 'maps'),
    defaultRouteFile: path.resolve(__dirname, '../data/curitiba-route.json'),
  });
  const runs = new RunManager({
    storeFile: path.join(tmpDir, 'runs.json'),
    mapManager,
  });

  const created = await runs.createRun({
    name: 'Curitiba Night 10K',
    distanceLabel: '10k',
    city: 'Curitiba',
    mapId: mapManager.primaryMapId,
    bannerActive: true,
  });
  assert.ok(created.inviteCode);
  assert.equal(created.bannerActive, true);

  const found = runs.findByInviteCode(created.inviteCode);
  assert.equal(found.id, created.id);

  const subbed = runs.subscribeUser(created.id, 'usr-1', {
    shownName: 'Matheus T.',
    bib: '1042',
    color: '#ff4d00',
    deviceIds: ['dev-phone-1', 'dev-phone-2'],
  });
  assert.equal(subbed.subscribed, true);
  assert.equal(subbed.mySubscription.shownName, 'Matheus T.');
  assert.deepEqual(subbed.mySubscription.deviceIds, ['dev-phone-1', 'dev-phone-2']);

  const match = runs.findSubscriptionForDevice('dev-phone-1');
  assert.ok(match);
  assert.equal(match.subscription.shownName, 'Matheus T.');
});
