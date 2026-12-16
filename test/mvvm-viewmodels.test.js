import test from 'node:test';
import assert from 'node:assert/strict';
import { RunsViewModel } from '../public/mvvm/runs-viewmodel.js';
import { DevicesViewModel } from '../public/mvvm/devices-viewmodel.js';
import { LiveViewModel } from '../public/mvvm/live-viewmodel.js';

const mockDeviceStore = {
  getPhoneDeviceId: () => 'mob-test-1',
  peekPhoneDeviceId: () => 'mob-test-1',
  loadProfile: () => ({ runnerId: 'mob-test-1', name: 'Matheus', bib: '101', color: '#ff4d00' }),
  saveProfile: () => {},
};

test('RunsViewModel loads state and opens QR / Subscribe modals without DOM', async () => {
  const mockApi = {
    getMe: async () => ({ user: { id: 'u1', displayName: 'Matheus', role: 'admin' } }),
    getRuns: async () => ({
      runs: [{ id: 'run-1', name: 'Curitiba 10K', inviteCode: 'CTBA-123', subscribed: false }],
    }),
    getMyDevices: async () => ({ devices: [{ deviceId: 'mob-test-1', label: 'POCO F5' }] }),
    getMaps: async () => ({ maps: [{ id: 'm1', name: '10K' }] }),
    getRunByCode: async () => ({ run: { id: 'run-1', name: 'Curitiba 10K' } }),
  };

  const vm = new RunsViewModel({ api: mockApi, deviceStore: mockDeviceStore });
  await vm.load();
  assert.equal(vm.state.runs.length, 1);
  assert.equal(vm.state.user.role, 'admin');

  vm.openQr('run-1');
  assert.equal(vm.state.activeQrRun.id, 'run-1');
  vm.closeQr();
  assert.equal(vm.state.activeQrRun, null);

  await vm.openByInviteCode('CTBA-123');
  assert.equal(vm.state.activeSubRun.id, 'run-1');
});

test('DevicesViewModel registers and removes user devices without DOM', async () => {
  let list = [];
  const mockApi = {
    getMe: async () => ({ user: { id: 'u1', displayName: 'Ana', role: 'user' } }),
    getMyDevices: async () => ({ devices: list }),
    getRunners: async () => ({ routeSession: { started: false, startedAt: null } }),
    saveMyDevice: async (d) => {
      list = [...list, { deviceId: d.deviceId || 'dev-2', ...d }];
      return { devices: list };
    },
    deleteMyDevice: async (id) => {
      list = list.filter((d) => d.deviceId !== id);
      return { devices: list };
    },
  };

  const vm = new DevicesViewModel({ api: mockApi, deviceStore: mockDeviceStore });
  await vm.load();
  await vm.registerThisPhone();
  assert.equal(vm.state.devices.length, 1);

  await vm.addDevice({ label: 'Backup', shownName: 'Ana 2', bib: '', color: '#38bdf8' });
  assert.equal(vm.state.devices.length, 2);

  await vm.removeDevice('mob-test-1');
  assert.equal(vm.state.devices.length, 1);
});

test('LiveViewModel throttles and sends GPS fixes without DOM', async () => {
  const sent = [];
  const mockApi = {
    getRoute: async () => ({ name: '42K', totalKm: 42.2, points: [], cumulativeMeters: [] }),
    getRuns: async () => ({ bannerRuns: [{ id: 'run-1', name: '42K', inviteCode: 'EAGLES-1' }] }),
    sendLocation: async (ping) => {
      sent.push(ping);
      return { accepted: 1 };
    },
  };

  const vm = new LiveViewModel({ api: mockApi, deviceStore: mockDeviceStore });
  await vm.init();
  assert.equal(vm.state.bannerRun.id, 'run-1');

  const ok = await vm.handlePosition({ latitude: -25.42, longitude: -49.27, accuracy: 10 });
  assert.equal(ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].runnerId, 'mob-test-1');
  assert.equal(sent[0].source, 'device-gps');
});
