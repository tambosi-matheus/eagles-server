const statusBadgeEl = document.getElementById('status-badge');
const alertBoxEl = document.getElementById('alert-box');
const routeSessionCardEl = document.getElementById('route-session-card');
const routeSessionTitleEl = document.getElementById('route-session-title');
const routeSessionSubEl = document.getElementById('route-session-sub');
const btnBeginRoute = document.getElementById('btn-begin-route');
const btnEndRoute = document.getElementById('btn-end-route');
const btnLogout = document.getElementById('btn-logout');
const deviceListEl = document.getElementById('device-list');

let state = {
  runners: [],
  routeSession: { started: false, startedAt: null, elapsedSeconds: 0 },
};
let mapState = {
  primaryMapId: null,
  maps: [],
  deviceMaps: {},
};
let busy = false;
let editingRunnerId = null;

function showError(msg) {
  if (!msg) {
    alertBoxEl.classList.add('hidden');
    alertBoxEl.textContent = '';
    return;
  }
  alertBoxEl.textContent = msg;
  alertBoxEl.classList.remove('hidden');
}

function initials(name) {
  return String(name || '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() || '')
    .join('');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderBatteryBadge(device) {
  const hasPct =
    device.batteryPct !== null &&
    device.batteryPct !== undefined &&
    Number.isFinite(Number(device.batteryPct));
  const status = device.batteryStatus || null;

  if (hasPct) {
    const pct = Math.round(Number(device.batteryPct));
    const levelClass = pct <= 15 ? 'battery-critical' : pct <= 30 ? 'battery-low' : 'battery-ok';
    return `<span class="battery-pill ${levelClass}" title="Battery level">${pct}%</span>`;
  }
  if (status === 'critical') return '<span class="battery-pill battery-critical">Battery Critical</span>';
  if (status === 'low') return '<span class="battery-pill battery-low">Low Battery</span>';
  if (status === 'ok') return '<span class="battery-pill battery-ok">Battery OK</span>';
  return '';
}

function renderRouteSelect(device) {
  const openMaps = (mapState.maps || []).filter((m) => m.open);
  if (openMaps.length === 0) return '';
  const primary = (mapState.maps || []).find((m) => m.isPrimary) || openMaps[0];
  const assignedId = mapState.deviceMaps?.[device.runnerId] || '';

  return `
    <label class="device-rate-row">
      <span>Route</span>
      <select
        class="interval-select route-select"
        data-route-id="${escapeHtml(device.runnerId)}"
        aria-label="Route for ${escapeHtml(device.name)}"
        ${busy ? 'disabled' : ''}
      >
        <option value="" ${!assignedId ? 'selected' : ''}>Default (${escapeHtml(primary ? primary.distanceLabel : 'Primary')})</option>
        ${openMaps
          .map(
            (m) =>
              `<option value="${escapeHtml(m.id)}" ${assignedId === m.id ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.distanceLabel)})</option>`
          )
          .join('')}
      </select>
    </label>`;
}

function formatClock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

function updateRouteSessionClock() {
  const session = state.routeSession || { started: false, startedAt: null };
  if (session.started && session.startedAt) {
    const elapsed = Math.max(0, Math.floor((Date.now() - session.startedAt) / 1000));
    routeSessionTitleEl.textContent = `Route Started · ${formatClock(elapsed)}`;
  }
}

function render() {
  const session = state.routeSession || { started: false, startedAt: null };
  routeSessionCardEl.classList.toggle('started', Boolean(session.started));
  if (session.started && session.startedAt) {
    updateRouteSessionClock();
    routeSessionSubEl.textContent =
      'Tracking distance traveled along the route from 0 km (including out-and-back overlaps)';
    btnBeginRoute.classList.add('hidden');
    btnEndRoute.classList.remove('hidden');
    btnEndRoute.disabled = busy;
  } else {
    routeSessionTitleEl.textContent = 'Route Not Started';
    routeSessionSubEl.textContent =
      'Press Begin Tracking when the run starts to track distance from 0 km';
    btnBeginRoute.classList.remove('hidden');
    btnEndRoute.classList.add('hidden');
    btnBeginRoute.disabled = busy;
  }

  const runners = state.runners || [];
  statusBadgeEl.textContent = `${runners.length} ${runners.length === 1 ? 'Runner' : 'Runners'}`;
  statusBadgeEl.className = runners.length > 0 ? 'badge badge-live' : 'badge badge-connecting';

  if (runners.length === 0) {
    deviceListEl.innerHTML = `
      <div class="empty-state">
        No runners sharing GPS yet.<br />
        Open the <a href="/" style="color:#ff4d00;font-weight:700;">Live Map</a> on your phone and tap <strong>Share Location</strong>.
      </div>`;
    return;
  }

  deviceListEl.innerHTML = runners
    .map((device) => {
      const isEditing = editingRunnerId === device.runnerId;
      const titleBlock = isEditing
        ? `
          <form class="edit-name-form" data-runner-id="${escapeHtml(device.runnerId)}">
            <input
              type="text"
              class="edit-name-input"
              value="${escapeHtml(device.name)}"
              maxlength="60"
              aria-label="Runner name"
              ${busy ? 'disabled' : ''}
            />
            <button type="submit" class="btn btn-primary btn-sm" ${busy ? 'disabled' : ''}>Save</button>
            <button type="button" class="btn btn-sm cancel-edit-btn" ${busy ? 'disabled' : ''}>Cancel</button>
          </form>`
        : `
          <div class="device-title">
            <span>${escapeHtml(device.name)}</span>
            ${device.bib ? `<span class="device-bib">#${escapeHtml(device.bib)}</span>` : ''}
            <button
              type="button"
              class="edit-name-btn"
              data-edit-id="${escapeHtml(device.runnerId)}"
              ${busy ? 'disabled' : ''}
            >
              Edit
            </button>
          </div>`;

      return `
        <div class="device-card active">
          <div class="device-avatar" style="background:${escapeHtml(device.color)}">
            ${escapeHtml(initials(device.name))}
          </div>
          <div class="device-info">
            ${titleBlock}
            <div class="device-meta-row">
              <span class="device-meta">${escapeHtml(device.deviceName)}</span>
              ${renderBatteryBadge(device)}
            </div>
            ${renderRouteSelect(device)}
          </div>
          <button
            type="button"
            class="btn btn-danger btn-sm remove-runner-btn"
            data-remove-id="${escapeHtml(device.runnerId)}"
            ${busy ? 'disabled' : ''}
          >
            Remove
          </button>
        </div>`;
    })
    .join('');

  for (const select of deviceListEl.querySelectorAll('.route-select')) {
    select.addEventListener('change', (ev) => {
      saveDeviceRoute(ev.target.dataset.routeId, ev.target.value || null);
    });
  }

  for (const btn of deviceListEl.querySelectorAll('.remove-runner-btn')) {
    btn.addEventListener('click', () => {
      removeRunner(btn.dataset.removeId);
    });
  }

  for (const btn of deviceListEl.querySelectorAll('.edit-name-btn')) {
    btn.addEventListener('click', () => {
      editingRunnerId = btn.dataset.editId;
      render();
      const input = deviceListEl.querySelector('.edit-name-input');
      if (input) {
        input.focus();
        input.select();
      }
    });
  }

  const editForm = deviceListEl.querySelector('.edit-name-form');
  if (editForm) {
    const input = editForm.querySelector('.edit-name-input');
    const cancelBtn = editForm.querySelector('.cancel-edit-btn');
    cancelBtn?.addEventListener('click', () => {
      editingRunnerId = null;
      render();
    });
    input?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        editingRunnerId = null;
        render();
      }
    });
    editForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const nextName = (input?.value || '').trim();
      if (!nextName) return;
      saveDeviceName(editForm.dataset.runnerId, nextName);
    });
  }
}

async function fetchStatus() {
  if (busy || editingRunnerId) return;
  try {
    const [runnersRes, mapsRes] = await Promise.all([
      fetch('/api/runners', { cache: 'no-store' }),
      fetch('/api/maps', { cache: 'no-store' }),
    ]);
    if (runnersRes.status === 401 || mapsRes.status === 401) {
      window.location.href = '/login?next=/devices';
      return;
    }
    if (!runnersRes.ok) throw new Error('status');
    state = await runnersRes.json();
    if (mapsRes.ok) {
      const mData = await mapsRes.json();
      mapState = {
        primaryMapId: mData.primaryMapId || null,
        maps: mData.maps || [],
        deviceMaps: mData.deviceMaps || {},
      };
    }
    showError('');
    render();
  } catch {
    showError('Unable to connect right now. Retrying…');
  }
}

async function saveDeviceRoute(runnerId, mapId) {
  busy = true;
  showError('');
  render();
  try {
    const res = await fetch('/api/maps/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runnerId, mapId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not update runner route.');
    mapState = {
      primaryMapId: data.primaryMapId || mapState.primaryMapId,
      maps: data.maps || mapState.maps,
      deviceMaps: data.deviceMaps || {},
    };
  } catch (err) {
    showError(err.message || 'Could not update runner route.');
  } finally {
    busy = false;
    render();
  }
}

async function saveDeviceName(runnerId, name) {
  busy = true;
  showError('');
  render();
  try {
    const res = await fetch('/api/runners/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runnerId, name }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not rename runner.');
    if (Array.isArray(data.runners)) state.runners = data.runners;
    editingRunnerId = null;
  } catch (err) {
    showError(err.message || 'Could not rename runner.');
  } finally {
    busy = false;
    render();
  }
}

async function removeRunner(runnerId) {
  busy = true;
  showError('');
  render();
  try {
    const res = await fetch('/api/runners/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runnerId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not remove runner.');
    if (Array.isArray(data.runners)) state.runners = data.runners;
  } catch (err) {
    showError(err.message || 'Could not remove runner.');
  } finally {
    busy = false;
    render();
  }
}

async function sendRouteSessionCommand(action) {
  busy = true;
  showError('');
  render();
  try {
    const res = await fetch('/api/tracking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not update route tracking.');
    state = { ...state, ...data };
  } catch (err) {
    showError(err.message || 'Could not update route tracking.');
  } finally {
    busy = false;
    render();
  }
}

btnBeginRoute?.addEventListener('click', () => sendRouteSessionCommand('start'));
btnEndRoute?.addEventListener('click', () => sendRouteSessionCommand('stop'));

setInterval(updateRouteSessionClock, 1000);

btnLogout?.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  window.location.href = '/login?next=/devices';
});

fetchStatus();
setInterval(fetchStatus, 4000);
