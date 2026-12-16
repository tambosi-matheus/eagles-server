import { DevicesViewModel } from './mvvm/devices-viewmodel.js';

const vm = new DevicesViewModel();

const statusBadgeEl = document.getElementById('status-badge');
const alertBoxEl = document.getElementById('alert-box');
const routeSessionCardEl = document.getElementById('route-session-card');
const routeSessionTitleEl = document.getElementById('route-session-title');
const routeSessionSubEl = document.getElementById('route-session-sub');
const btnBeginRoute = document.getElementById('btn-begin-route');
const btnEndRoute = document.getElementById('btn-end-route');
const btnRegisterThisPhone = document.getElementById('btn-register-this-phone');
const addDeviceForm = document.getElementById('add-device-form');
const deviceListEl = document.getElementById('device-list');
const btnLogout = document.getElementById('btn-logout');

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function initials(name) {
  return String(name || '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() || '')
    .join('');
}

function formatClock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

function updateClock() {
  const session = vm.state.routeSession;
  if (session?.started && session.startedAt) {
    const elapsed = Math.max(0, Math.floor((Date.now() - session.startedAt) / 1000));
    routeSessionTitleEl.textContent = `Route Started · ${formatClock(elapsed)}`;
  }
}

function render(state) {
  if (state.unauthorized) {
    window.location.href = '/login?next=/devices';
    return;
  }

  alertBoxEl.textContent = state.error || '';
  alertBoxEl.classList.toggle('hidden', !state.error);

  const isAdmin = state.user?.role === 'admin';
  routeSessionCardEl.classList.toggle('hidden', !isAdmin);
  if (isAdmin) {
    routeSessionCardEl.classList.toggle('started', Boolean(state.routeSession?.started));
    if (state.routeSession?.started && state.routeSession.startedAt) {
      updateClock();
      routeSessionSubEl.textContent = 'Tracking distance traveled from 0 km';
      btnBeginRoute.classList.add('hidden');
      btnEndRoute.classList.remove('hidden');
    } else {
      routeSessionTitleEl.textContent = 'Route Not Started';
      routeSessionSubEl.textContent = 'Press Begin Tracking when the run starts to track from 0 km';
      btnBeginRoute.classList.remove('hidden');
      btnEndRoute.classList.add('hidden');
    }
  }

  statusBadgeEl.textContent = `${state.devices.length} ${state.devices.length === 1 ? 'Device' : 'Devices'}`;

  if (state.devices.length === 0) {
    deviceListEl.innerHTML = `
      <div class="empty-state">
        No devices registered yet.<br />
        Tap <strong>+ This Phone</strong> above to add this device, then subscribe to a run in <strong>Runs</strong>.
      </div>`;
    return;
  }

  deviceListEl.innerHTML = state.devices
    .map((d) => {
      const isThisPhone = d.deviceId === state.thisPhoneId;
      return `
        <div class="device-card ${isThisPhone ? 'active' : ''}">
          <div class="device-avatar" style="background:${escapeHtml(d.color || '#ff4d00')}">
            ${escapeHtml(initials(d.shownName || d.label))}
          </div>
          <div class="device-info">
            <div class="device-title">
              <span>${escapeHtml(d.label)}</span>
              ${isThisPhone ? '<span class="pill pill-green">This Phone</span>' : ''}
            </div>
            <div class="device-meta-row">
              <span class="device-meta">Shown as: <strong>${escapeHtml(d.shownName)}</strong>${d.bib ? ` · #${escapeHtml(d.bib)}` : ''}</span>
            </div>
          </div>
          <button type="button" class="btn btn-danger btn-sm btn-remove" data-id="${escapeHtml(d.deviceId)}">
            Remove
          </button>
        </div>`;
    })
    .join('');

  deviceListEl.querySelectorAll('.btn-remove').forEach((btn) => {
    btn.addEventListener('click', () => vm.removeDevice(btn.dataset.id));
  });
}

vm.subscribe(render);

btnRegisterThisPhone.addEventListener('click', () => vm.registerThisPhone());

addDeviceForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const ok = await vm.addDevice({
    label: document.getElementById('dev-label').value.trim(),
    shownName: document.getElementById('dev-shown-name').value.trim(),
    bib: document.getElementById('dev-bib').value.trim(),
    color: document.getElementById('dev-color').value,
  });
  if (ok) addDeviceForm.reset();
});

btnBeginRoute?.addEventListener('click', () => vm.setTracking('start'));
btnEndRoute?.addEventListener('click', () => vm.setTracking('stop'));

btnLogout?.addEventListener('click', async () => {
  await vm.logout();
  window.location.href = '/login?next=/devices';
});

setInterval(updateClock, 1000);
vm.load();
