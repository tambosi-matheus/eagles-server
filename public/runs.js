import { RunsViewModel } from './mvvm/runs-viewmodel.js';

const vm = new RunsViewModel();

const roleBadgeEl = document.getElementById('role-badge');
const alertBoxEl = document.getElementById('alert-box');
const runsListEl = document.getElementById('runs-list');
const joinCodeForm = document.getElementById('join-code-form');
const joinCodeInput = document.getElementById('join-code-input');
const admCreateSection = document.getElementById('adm-create-section');
const createRunForm = document.getElementById('create-run-form');
const runMapSelect = document.getElementById('run-map-select');
const btnLogout = document.getElementById('btn-logout');

const subModalEl = document.getElementById('sub-modal');
const subFormEl = document.getElementById('sub-form');
const subModalTitleEl = document.getElementById('sub-modal-title');
const subModalSubEl = document.getElementById('sub-modal-sub');
const subShownNameEl = document.getElementById('sub-shown-name');
const subBibEl = document.getElementById('sub-bib');
const subColorEl = document.getElementById('sub-color');
const subDeviceListEl = document.getElementById('sub-device-list');
const btnQuickAddPhone = document.getElementById('btn-quick-add-phone');
const btnSubCancel = document.getElementById('btn-sub-cancel');

const qrModalEl = document.getElementById('qr-modal');
const qrTitleEl = document.getElementById('qr-title');
const qrImgEl = document.getElementById('qr-img');
const qrCodeTextEl = document.getElementById('qr-code-text');
const btnQrCopy = document.getElementById('btn-qr-copy');
const btnQrClose = document.getElementById('btn-qr-close');

let lastSubRunId = null;
let activeQrUrl = '';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderSubDevices(devices, selectedIds) {
  const selected = new Set(selectedIds || []);
  if (devices.length === 0) {
    subDeviceListEl.innerHTML =
      '<div class="muted" style="font-size:12px;">No devices yet. Tap <strong>+ Add This Phone</strong> above.</div>';
    return;
  }
  subDeviceListEl.innerHTML = devices
    .map(
      (d) => `
        <label class="device-check-item">
          <input type="checkbox" value="${escapeHtml(d.deviceId)}" ${selected.has(d.deviceId) ? 'checked' : ''} />
          <span><strong>${escapeHtml(d.label)}</strong> · ${escapeHtml(d.shownName)}</span>
        </label>`
    )
    .join('');
}

function render(state) {
  if (state.unauthorized) {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
    return;
  }

  alertBoxEl.textContent = state.error || '';
  alertBoxEl.classList.toggle('hidden', !state.error);

  const isAdmin = state.user?.role === 'admin';
  roleBadgeEl.textContent = isAdmin ? 'ADM' : state.user?.displayName || 'Runner';
  admCreateSection.classList.toggle('hidden', !isAdmin);

  if (state.maps.length > 0 && runMapSelect.options.length !== state.maps.length) {
    runMapSelect.innerHTML = state.maps
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} (${escapeHtml(m.distanceLabel || `${m.totalKm}k`)})</option>`
      )
      .join('');
  }

  if (state.runs.length === 0) {
    runsListEl.innerHTML = '<div class="empty-state">No runs created yet.</div>';
  } else {
    runsListEl.innerHTML = state.runs
      .map((r) => {
        const subText = r.subscribed
          ? `Subscribed as ${escapeHtml(r.mySubscription?.shownName || state.user?.displayName)} (${(r.mySubscription?.deviceIds || []).length} device${(r.mySubscription?.deviceIds || []).length === 1 ? '' : 's'})`
          : `${r.subscriberCount} runner${r.subscriberCount === 1 ? '' : 's'} subscribed`;

        return `
          <article class="run-card ${r.subscribed ? 'subscribed' : ''}">
            <div class="run-head">
              <div>
                <div class="run-title">${escapeHtml(r.name)}</div>
                <div class="run-meta">
                  ${escapeHtml(r.distanceLabel || `${r.totalKm} km`)}${r.city ? ` · ${escapeHtml(r.city)}` : ''}${r.date ? ` · ${escapeHtml(r.date)}` : ''}
                </div>
              </div>
              <div class="run-badges">
                ${r.isActiveRun ? '<span class="pill pill-accent">Active</span>' : ''}
                ${r.subscribed ? '<span class="pill pill-green">Subscribed</span>' : ''}
              </div>
            </div>
            <div class="run-meta">${subText}</div>
            <div class="run-actions">
              <button class="btn btn-primary btn-sm btn-sub" data-run-id="${escapeHtml(r.id)}" type="button">
                ${r.subscribed ? 'Edit Tracking' : 'Subscribe'}
              </button>
              ${r.subscribed ? `<button class="btn btn-sm btn-unsub" data-run-id="${escapeHtml(r.id)}" type="button">Unsubscribe</button>` : ''}
              ${
                isAdmin
                  ? `
                    <button class="btn btn-sm btn-qr" data-run-id="${escapeHtml(r.id)}" type="button">QR Code</button>
                    <button class="btn btn-sm btn-banner" data-run-id="${escapeHtml(r.id)}" data-next="${!r.bannerActive}" type="button">Banner: ${r.bannerActive ? 'On' : 'Off'}</button>
                    ${!r.isActiveRun ? `<button class="btn btn-sm btn-select" data-run-id="${escapeHtml(r.id)}" type="button">Set Active</button>` : ''}
                  `
                  : ''
              }
            </div>
          </article>`;
      })
      .join('');

    runsListEl.querySelectorAll('.btn-sub').forEach((b) => b.addEventListener('click', () => vm.openSubscribe(b.dataset.runId)));
    runsListEl.querySelectorAll('.btn-unsub').forEach((b) => b.addEventListener('click', () => vm.unsubscribe(b.dataset.runId)));
    runsListEl.querySelectorAll('.btn-qr').forEach((b) => b.addEventListener('click', () => vm.openQr(b.dataset.runId)));
    runsListEl.querySelectorAll('.btn-banner').forEach((b) => b.addEventListener('click', () => vm.toggleBanner(b.dataset.runId, b.dataset.next === 'true')));
    runsListEl.querySelectorAll('.btn-select').forEach((b) => b.addEventListener('click', () => vm.selectActiveRun(b.dataset.runId)));
  }

  // Subscribe modal
  const subRun = state.activeSubRun;
  subModalEl.classList.toggle('hidden', !subRun);
  if (subRun && subRun.id !== lastSubRunId) {
    lastSubRunId = subRun.id;
    subModalTitleEl.textContent = subRun.subscribed ? `Edit Tracking · ${subRun.name}` : `Subscribe · ${subRun.name}`;
    subModalSubEl.textContent = `${subRun.distanceLabel || `${subRun.totalKm} km`} · Choose your shown name and tracked devices.`;
    subShownNameEl.value = subRun.mySubscription?.shownName || state.user?.displayName || '';
    subBibEl.value = subRun.mySubscription?.bib || '';
    subColorEl.value = subRun.mySubscription?.color || '#ff4d00';
    const defaultIds = subRun.mySubscription?.deviceIds || (state.devices[0] ? [state.devices[0].deviceId] : []);
    renderSubDevices(state.devices, defaultIds);
  } else if (!subRun) {
    lastSubRunId = null;
  }

  // QR modal
  const qrRun = state.activeQrRun;
  qrModalEl.classList.toggle('hidden', !qrRun);
  if (qrRun) {
    activeQrUrl = `${window.location.origin}/join/${encodeURIComponent(qrRun.inviteCode)}`;
    qrTitleEl.textContent = `${qrRun.name} · QR Code`;
    qrCodeTextEl.textContent = `${qrRun.inviteCode} · ${activeQrUrl}`;
    qrImgEl.src = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=8&data=${encodeURIComponent(activeQrUrl)}`;
  }
}

vm.subscribe(render);

btnSubCancel.addEventListener('click', () => vm.closeSubscribe());
subModalEl.addEventListener('click', (ev) => {
  if (ev.target === subModalEl) vm.closeSubscribe();
});

btnQuickAddPhone.addEventListener('click', async () => {
  const checked = Array.from(subDeviceListEl.querySelectorAll('input:checked')).map((i) => i.value);
  const id = await vm.quickAddThisPhone({ shownName: subShownNameEl.value.trim(), color: subColorEl.value });
  if (!checked.includes(id)) checked.push(id);
  renderSubDevices(vm.state.devices, checked);
});

subFormEl.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (!vm.state.activeSubRun) return;
  const deviceIds = Array.from(subDeviceListEl.querySelectorAll('input:checked')).map((i) => i.value);
  vm.saveSubscription({
    runId: vm.state.activeSubRun.id,
    shownName: subShownNameEl.value.trim(),
    bib: subBibEl.value.trim(),
    color: subColorEl.value,
    deviceIds,
  });
});

btnQrClose.addEventListener('click', () => vm.closeQr());
qrModalEl.addEventListener('click', (ev) => {
  if (ev.target === qrModalEl) vm.closeQr();
});
btnQrCopy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(activeQrUrl);
    btnQrCopy.textContent = 'Copied!';
    setTimeout(() => (btnQrCopy.textContent = 'Copy Invite Link'), 1800);
  } catch {
    prompt('Copy invite link:', activeQrUrl);
  }
});

joinCodeForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const code = joinCodeInput.value.trim();
  if (code) vm.openByInviteCode(code);
});

createRunForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const file = document.getElementById('run-track-file').files?.[0];
  let gpx;
  let json;
  if (file) {
    const text = await file.text();
    if (file.name.toLowerCase().endsWith('.gpx')) gpx = text;
    else json = text;
  }
  const created = await vm.createRun({
    name: document.getElementById('run-name').value.trim(),
    distanceLabel: document.getElementById('run-distance').value.trim(),
    date: document.getElementById('run-date').value,
    mapId: runMapSelect.value || undefined,
    gpx,
    json,
    bannerActive: document.getElementById('run-banner').checked,
  });
  if (created) createRunForm.reset();
});

btnLogout?.addEventListener('click', async () => {
  await vm.logout();
  window.location.href = '/login?next=/runs';
});

vm.load().then(() => {
  if (window.location.pathname.startsWith('/join/')) {
    const code = decodeURIComponent(window.location.pathname.slice('/join/'.length));
    vm.openByInviteCode(code);
  }
});
