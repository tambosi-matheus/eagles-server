/* global L */
import { LiveViewModel } from './mvvm/live-viewmodel.js';

const vm = new LiveViewModel();

const map = L.map('map', { zoomControl: false }).setView([-25.4284, -49.2733], 13);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

const routeNameEl = document.getElementById('route-name');
const badgeEl = document.getElementById('connection-badge');
const runnerCountEl = document.getElementById('runner-count');
const runnerListEl = document.getElementById('runner-list');
const sheetEl = document.getElementById('sheet');
const sheetToggleEl = document.getElementById('sheet-toggle');
const btnFit = document.getElementById('btn-fit');
const btnRaw = document.getElementById('btn-raw');
const btnLogout = document.getElementById('btn-logout');

const runJoinBannerEl = document.getElementById('run-join-banner');
const runJoinTitleEl = document.getElementById('run-join-title');
const runJoinSubEl = document.getElementById('run-join-sub');
const runJoinCtaEl = document.getElementById('run-join-cta');

const btnShareLocation = document.getElementById('btn-share-location');
const gpsBtnLabelEl = document.getElementById('gps-btn-label');
const gpsBannerEl = document.getElementById('gps-status-banner');
const gpsStatusTextEl = document.getElementById('gps-status-text');
const btnEditProfile = document.getElementById('btn-edit-profile');
const profileModalEl = document.getElementById('profile-modal');
const profileFormEl = document.getElementById('profile-form');
const profileNameInput = document.getElementById('profile-name');
const profileBibInput = document.getElementById('profile-bib');
const profileColorInput = document.getElementById('profile-color');
const btnProfileCancel = document.getElementById('btn-profile-cancel');

let routeLayer = null;
let routeRendered = false;
let watchId = null;
let wakeLock = null;
const markers = new Map();
const rawMarkers = new Map();

function formatPace(secPerKm) {
  if (!secPerKm || !Number.isFinite(secPerKm)) return '--:-- /km';
  return `${Math.floor(secPerKm / 60)}:${String(Math.round(secPerKm % 60)).padStart(2, '0')} /km`;
}

function formatAge(ageSeconds) {
  if (ageSeconds < 60) return `${ageSeconds}s ago`;
  return `${Math.floor(ageSeconds / 60)}m ${ageSeconds % 60}s ago`;
}

function formatEta(etaSeconds) {
  if (!etaSeconds || !Number.isFinite(etaSeconds)) return '';
  const h = Math.floor(etaSeconds / 3600);
  const m = Math.floor((etaSeconds % 3600) / 60);
  return h > 0 ? `ETA ${h}h ${m}m` : `ETA ${m}m`;
}

function initials(name) {
  return String(name || '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() || '')
    .join('');
}

function hasValidLocation(r) {
  return r && r.hasLocation !== false && Number.isFinite(r.displayLat) && Number.isFinite(r.displayLon);
}

function renderRouteOnce(route) {
  if (!route || routeRendered) return;
  routeRendered = true;
  const openMaps = Array.isArray(route.openMaps) && route.openMaps.length > 0 ? route.openMaps : [route];
  routeNameEl.textContent =
    openMaps.length > 1
      ? `${openMaps.map((m) => m.distanceLabel || `${m.totalKm}k`).join(' · ')} (${openMaps.length} maps)`
      : `${route.name} (${route.totalKm} km)`;

  const group = L.featureGroup();
  for (const m of openMaps) {
    if (!Array.isArray(m.points) || m.points.length < 2) continue;
    L.polyline(m.points, {
      color: m.color || '#ff4d00',
      weight: m.isPrimary ? 5 : 4,
      opacity: m.isPrimary ? 0.9 : 0.78,
    })
      .bindTooltip(`${m.name} (${m.distanceLabel || `${m.totalKm}k`})`, { sticky: true })
      .addTo(group);
  }
  routeLayer = group.addTo(map);

  if (route.points.length > 0) {
    L.marker(route.points[0], {
      icon: L.divIcon({
        className: '',
        html: `<div class="km-marker" style="border-color:#22c55e">START</div>`,
        iconSize: [44, 20],
        iconAnchor: [22, 10],
      }),
    }).addTo(map);
  }

  let nextKm = 2;
  for (let i = 1; i < route.cumulativeMeters.length; i++) {
    if (route.cumulativeMeters[i] / 1000 >= nextKm) {
      L.marker(route.points[i], {
        icon: L.divIcon({
          className: '',
          html: `<div class="km-marker">${nextKm}k</div>`,
          iconSize: [28, 18],
          iconAnchor: [14, 9],
        }),
        interactive: false,
      }).addTo(map);
      nextKm += 2;
    }
  }
  map.fitBounds(routeLayer.getBounds(), { padding: [40, 80] });
}

function syncMapMarkers(state) {
  const incoming = new Set(state.runners.map((r) => r.runnerId));
  for (const [id, m] of markers.entries()) {
    if (!incoming.has(id)) {
      m.remove();
      markers.delete(id);
    }
  }
  for (const [id, m] of rawMarkers.entries()) {
    if (!incoming.has(id)) {
      m.remove();
      rawMarkers.delete(id);
    }
  }

  for (const r of state.runners) {
    if (!hasValidLocation(r)) continue;
    const pos = [r.displayLat, r.displayLon];
    const icon = L.divIcon({
      className: '',
      html: `<div class="runner-marker-pin" style="background:${r.color}">${r.name} · ${r.distanceKm.toFixed(1)}k</div>`,
      iconSize: [110, 28],
      iconAnchor: [55, 14],
    });

    if (markers.has(r.runnerId)) {
      markers.get(r.runnerId).setLatLng(pos).setIcon(icon);
    } else {
      const m = L.marker(pos, { icon }).addTo(map);
      m.on('click', () => {
        vm.selectRunner(r.runnerId);
        map.setView(pos, 15, { animate: true });
      });
      markers.set(r.runnerId, m);
    }

    if (Number.isFinite(r.rawLat) && Number.isFinite(r.rawLon)) {
      const rawPos = [r.rawLat, r.rawLon];
      let rawM = rawMarkers.get(r.runnerId);
      if (!rawM) {
        rawM = L.circleMarker(rawPos, {
          radius: 5,
          color: '#ffffff',
          weight: 1.5,
          fillColor: r.color,
          fillOpacity: 0.65,
        });
        rawMarkers.set(r.runnerId, rawM);
      } else {
        rawM.setLatLng(rawPos);
      }
      if (state.showRawGps && !map.hasLayer(rawM)) rawM.addTo(map);
      if (!state.showRawGps && map.hasLayer(rawM)) rawM.remove();
    }

    if (state.selectedRunnerId === r.runnerId) {
      map.panTo(pos, { animate: true });
    }
  }
}

function render(state) {
  if (state.unauthorized) {
    stopWatch();
    window.location.href = '/login?next=/';
    return;
  }

  renderRouteOnce(state.route);

  badgeEl.classList.toggle('hidden', !state.hasRaceToday);
  if (state.hasRaceToday) {
    badgeEl.textContent = state.connected ? 'Live' : 'Reconnecting…';
    badgeEl.className = state.connected ? 'badge badge-live' : 'badge badge-connecting';
  }

  btnRaw.textContent = `GPS Dots: ${state.showRawGps ? 'On' : 'Off'}`;
  btnRaw.classList.toggle('active', state.showRawGps);

  btnShareLocation.classList.toggle('tracking', state.trackingActive);
  gpsBtnLabelEl.textContent = state.trackingActive ? 'Stop GPS' : 'Share Location';

  gpsStatusTextEl.textContent = state.gpsMessage || '';
  gpsBannerEl.classList.toggle('error', state.gpsError);
  gpsBannerEl.classList.toggle('hidden', !state.gpsMessage);

  if (state.bannerRun) {
    runJoinTitleEl.textContent = `${state.bannerRun.name}${state.bannerRun.distanceLabel ? ` (${state.bannerRun.distanceLabel})` : ''}`;
    runJoinSubEl.textContent = 'Tap to subscribe and choose your tracked devices';
    runJoinCtaEl.href = `/join/${encodeURIComponent(state.bannerRun.inviteCode)}`;
    runJoinBannerEl.classList.remove('hidden');
    document.body.classList.add('has-join-banner');
  } else {
    runJoinBannerEl.classList.add('hidden');
    document.body.classList.remove('has-join-banner');
  }

  syncMapMarkers(state);

  runnerCountEl.textContent = String(state.runners.length);
  if (state.runners.length === 0) {
    runnerListEl.innerHTML = `
      <div class="empty-state">
        No runners on the course yet.<br />
        Tap <strong>Share Location</strong> above to allow GPS access and track your movement live.
      </div>`;
    return;
  }

  runnerListEl.innerHTML = state.runners
    .map((r) => {
      const hasLoc = hasValidLocation(r);
      const eta = formatEta(r.etaSeconds);
      const metaText = hasLoc
        ? `Updated ${formatAge(r.ageSeconds)} · ${r.interpolated ? 'estimated' : 'live'}${eta ? ` · ${eta}` : ''}`
        : 'Waiting for location…';
      return `
        <div class="runner-card ${r.runnerId === state.selectedRunnerId ? 'selected' : ''}" data-id="${r.runnerId}">
          <div class="runner-dot" style="background:${r.color}">${initials(r.name)}</div>
          <div class="runner-main">
            <div class="runner-name">
              <span>${r.name}</span>
              ${r.bib ? `<span class="runner-bib">#${r.bib}</span>` : ''}
            </div>
            <div class="runner-meta">${metaText}</div>
          </div>
          <div class="runner-stats">
            <div class="runner-km">${hasLoc ? `${r.distanceKm.toFixed(2)} km` : '-- km'}</div>
            <div class="runner-pace">${hasLoc ? formatPace(r.paceSecPerKm) : 'Locating…'}</div>
          </div>
        </div>`;
    })
    .join('');

  runnerListEl.querySelectorAll('.runner-card').forEach((card) => {
    card.addEventListener('click', () => {
      const r = vm.state.runners.find((x) => x.runnerId === card.dataset.id);
      vm.selectRunner(card.dataset.id);
      if (hasValidLocation(r)) map.setView([r.displayLat, r.displayLon], 15, { animate: true });
    });
  });
}

vm.subscribe(render);

// Browser Geolocation + WakeLock wiring
async function requestWakeLock() {
  if (!('wakeLock' in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => (wakeLock = null));
  } catch {
    // Best effort
  }
}

function stopWatch() {
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  vm.setTrackingState(false, '', false);
}

function startWatch() {
  if (!('geolocation' in navigator)) {
    vm.setTrackingState(false, 'Geolocation is not supported by this browser.', true);
    return;
  }
  if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    vm.setTrackingState(false, 'Mobile browsers require HTTPS (or localhost) for GPS access.', true);
    return;
  }
  if (watchId !== null) return;

  vm.setTrackingState(true, 'Requesting location permission…', false);
  watchId = navigator.geolocation.watchPosition(
    (pos) =>
      vm.handlePosition({
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        timestamp: pos.timestamp,
      }),
    (err) => {
      if (err.code === err.PERMISSION_DENIED) {
        stopWatch();
        vm.setTrackingState(false, 'Location permission denied. Enable location access in browser settings.', true);
      } else {
        vm.setTrackingState(true, 'Waiting for GPS signal…', true);
      }
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
  );
  requestWakeLock();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && watchId !== null) requestWakeLock();
});

if (typeof navigator.getBattery === 'function') {
  navigator
    .getBattery()
    .then((bat) => {
      const update = () => vm.setBatteryPct(Math.round(bat.level * 100));
      update();
      bat.addEventListener('levelchange', update);
    })
    .catch(() => {});
}

function openProfileModal() {
  profileNameInput.value = vm.state.profile.name || '';
  profileBibInput.value = vm.state.profile.bib || '';
  profileColorInput.value = vm.state.profile.color || '#ff4d00';
  profileModalEl.classList.remove('hidden');
  profileNameInput.focus();
}

btnShareLocation?.addEventListener('click', () => {
  if (watchId !== null) return stopWatch();
  if (!vm.state.profile.name) openProfileModal();
  else startWatch();
});

btnEditProfile?.addEventListener('click', openProfileModal);
btnProfileCancel?.addEventListener('click', () => profileModalEl.classList.add('hidden'));
profileModalEl?.addEventListener('click', (ev) => {
  if (ev.target === profileModalEl) profileModalEl.classList.add('hidden');
});

profileFormEl?.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (!profileNameInput.value.trim()) return;
  vm.saveProfile({
    name: profileNameInput.value.trim(),
    bib: profileBibInput.value.trim(),
    color: profileColorInput.value,
  });
  profileModalEl.classList.add('hidden');
  if (watchId === null) startWatch();
});

sheetToggleEl.addEventListener('click', () => sheetEl.classList.toggle('collapsed'));
btnFit.addEventListener('click', () => {
  vm.selectRunner(null);
  if (routeLayer) map.fitBounds(routeLayer.getBounds(), { padding: [40, 80] });
});
btnRaw.addEventListener('click', () => vm.toggleRawGps());
btnLogout?.addEventListener('click', async () => {
  stopWatch();
  await vm.logout();
  window.location.href = '/login?next=/';
});

vm.init().then(() => {
  const es = new EventSource('/api/stream');
  es.onopen = () => vm.setConnected(true);
  es.onerror = () => vm.setConnected(false);
  es.addEventListener('snapshot', (ev) => vm.applySnapshot(JSON.parse(ev.data).runners));
  es.addEventListener('tick', (ev) => vm.applySnapshot(JSON.parse(ev.data).runners));
  es.addEventListener('runner_update', (ev) => vm.upsertRunner(JSON.parse(ev.data)));
});
