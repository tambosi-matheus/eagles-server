/* global L */
const map = L.map('map', {
  zoomControl: false,
}).setView([-25.4284, -49.2733], 13);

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

// Geolocation tracking UI elements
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

const PROFILE_STORAGE_KEY = 'eagles_runner_profile_v1';
const MIN_SEND_INTERVAL_MS = 4000;
const HEARTBEAT_SEND_MS = 15000;
const MIN_MOVE_METERS = 4;

let routeLayer = null;
let showRawGps = false;
let selectedRunnerId = null;
const runnersById = new Map();
const markers = new Map();
const rawMarkers = new Map();

// Device GPS tracking state
let watchId = null;
let wakeLock = null;
let lastSentAt = 0;
let lastSentCoords = null;
let latestBatteryPct = null;

function loadProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.runnerId) return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `mob-${crypto.randomUUID().slice(0, 8)}`
      : `mob-${Math.random().toString(36).slice(2, 10)}`;
  return { runnerId: id, name: '', bib: '', color: '#ff4d00' };
}

function saveProfile(profile) {
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage errors
  }
}

let runnerProfile = loadProfile();

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function showGpsBanner(text, { error = false } = {}) {
  if (!text) {
    gpsBannerEl.classList.add('hidden');
    gpsBannerEl.classList.remove('error');
    gpsStatusTextEl.textContent = '';
    return;
  }
  gpsStatusTextEl.textContent = text;
  gpsBannerEl.classList.toggle('error', error);
  gpsBannerEl.classList.remove('hidden');
}

function updateGpsButton() {
  const active = watchId !== null;
  btnShareLocation.classList.toggle('tracking', active);
  gpsBtnLabelEl.textContent = active ? 'Stop GPS' : 'Share Location';
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator) || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    // Wake Lock is best-effort
  }
}

async function releaseWakeLock() {
  if (!wakeLock) return;
  try {
    await wakeLock.release();
  } catch {
    // Ignore
  }
  wakeLock = null;
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && watchId !== null) {
    requestWakeLock();
  }
});

if (typeof navigator.getBattery === 'function') {
  navigator
    .getBattery()
    .then((bat) => {
      const update = () => {
        latestBatteryPct = Math.round(bat.level * 100);
      };
      update();
      bat.addEventListener('levelchange', update);
    })
    .catch(() => {});
}

async function sendDevicePing(position) {
  const { latitude, longitude, accuracy } = position.coords;
  const now = Date.now();

  if (lastSentCoords) {
    const dt = now - lastSentAt;
    const moved = haversineMeters(lastSentCoords.lat, lastSentCoords.lon, latitude, longitude);
    if (dt < MIN_SEND_INTERVAL_MS) return;
    if (moved < MIN_MOVE_METERS && dt < HEARTBEAT_SEND_MS) return;
  }

  lastSentAt = now;
  lastSentCoords = { lat: latitude, lon: longitude };

  const accText = Number.isFinite(accuracy) ? `±${Math.round(accuracy)}m` : '';
  showGpsBanner(`Tracking as ${runnerProfile.name}${accText ? ` · GPS ${accText}` : ''}`);

  try {
    const res = await fetch('/api/locations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runnerId: runnerProfile.runnerId,
        name: runnerProfile.name,
        bib: runnerProfile.bib || '',
        color: runnerProfile.color || '#ff4d00',
        lat: latitude,
        lon: longitude,
        accuracyMeters: Number.isFinite(accuracy) ? Math.round(accuracy) : null,
        batteryPct: latestBatteryPct,
        timestamp: position.timestamp || now,
        source: 'device-gps',
      }),
    });
    if (res.status === 401) {
      stopLocationTracking();
      window.location.href = '/login?next=/';
      return;
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showGpsBanner(err.error || 'Failed to send GPS location', { error: true });
    }
  } catch {
    showGpsBanner('Network offline — retrying on next GPS fix…', { error: true });
  }
}

function startLocationTracking() {
  if (!('geolocation' in navigator)) {
    showGpsBanner('Geolocation is not supported by this browser.', { error: true });
    return;
  }
  if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    showGpsBanner('Mobile browsers require HTTPS (or localhost) for GPS access.', { error: true });
    return;
  }

  if (watchId !== null) return;

  lastSentAt = 0;
  lastSentCoords = null;
  showGpsBanner('Requesting location permission…');

  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      sendDevicePing(pos);
      if (selectedRunnerId === null) {
        selectedRunnerId = runnerProfile.runnerId;
      }
    },
    (err) => {
      if (err.code === err.PERMISSION_DENIED) {
        stopLocationTracking();
        showGpsBanner('Location permission denied. Enable location access in your browser settings.', {
          error: true,
        });
      } else if (err.code === err.POSITION_UNAVAILABLE) {
        showGpsBanner('Waiting for GPS signal…', { error: true });
      } else if (err.code === err.TIMEOUT) {
        showGpsBanner('GPS fix timed out — retrying…', { error: true });
      } else {
        showGpsBanner(err.message || 'Location error', { error: true });
      }
    },
    {
      enableHighAccuracy: true,
      maximumAge: 5000,
      timeout: 15000,
    }
  );

  requestWakeLock();
  updateGpsButton();
}

function stopLocationTracking() {
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  releaseWakeLock();
  updateGpsButton();
  showGpsBanner('');
}

function openProfileModal() {
  profileNameInput.value = runnerProfile.name || '';
  profileBibInput.value = runnerProfile.bib || '';
  profileColorInput.value = runnerProfile.color || '#ff4d00';
  profileModalEl.classList.remove('hidden');
  profileNameInput.focus();
}

function closeProfileModal() {
  profileModalEl.classList.add('hidden');
}

btnShareLocation?.addEventListener('click', () => {
  if (watchId !== null) {
    stopLocationTracking();
    return;
  }
  if (!runnerProfile.name) {
    openProfileModal();
  } else {
    startLocationTracking();
  }
});

btnEditProfile?.addEventListener('click', () => {
  openProfileModal();
});

btnProfileCancel?.addEventListener('click', () => {
  closeProfileModal();
});

profileModalEl?.addEventListener('click', (ev) => {
  if (ev.target === profileModalEl) closeProfileModal();
});

profileFormEl?.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const name = profileNameInput.value.trim();
  if (!name) return;
  runnerProfile = {
    ...runnerProfile,
    name,
    bib: profileBibInput.value.trim(),
    color: profileColorInput.value || '#ff4d00',
  };
  saveProfile(runnerProfile);
  closeProfileModal();
  if (watchId === null) {
    startLocationTracking();
  } else {
    lastSentAt = 0; // Push updated name/color on next fix
    showGpsBanner(`Tracking as ${runnerProfile.name}`);
  }
});

sheetToggleEl.addEventListener('click', () => {
  sheetEl.classList.toggle('collapsed');
});

btnFit.addEventListener('click', () => {
  selectedRunnerId = null;
  if (routeLayer) {
    map.fitBounds(routeLayer.getBounds(), { padding: [40, 80] });
  }
  renderRunnerList();
});

btnRaw.addEventListener('click', () => {
  showRawGps = !showRawGps;
  btnRaw.textContent = `GPS Dots: ${showRawGps ? 'On' : 'Off'}`;
  btnRaw.classList.toggle('active', showRawGps);
  for (const [, rawLayer] of rawMarkers) {
    if (showRawGps) {
      rawLayer.addTo(map);
    } else {
      rawLayer.remove();
    }
  }
});

btnLogout?.addEventListener('click', async () => {
  stopLocationTracking();
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  window.location.href = '/login?next=/';
});

function formatPace(secPerKm) {
  if (!secPerKm || !Number.isFinite(secPerKm)) return '--:-- /km';
  const mins = Math.floor(secPerKm / 60);
  const secs = Math.round(secPerKm % 60);
  return `${mins}:${String(secs).padStart(2, '0')} /km`;
}

function formatAge(ageSeconds) {
  if (ageSeconds < 60) return `${ageSeconds}s ago`;
  const mins = Math.floor(ageSeconds / 60);
  const secs = ageSeconds % 60;
  return `${mins}m ${secs}s ago`;
}

function formatEta(etaSeconds) {
  if (!etaSeconds || !Number.isFinite(etaSeconds)) return '';
  const h = Math.floor(etaSeconds / 3600);
  const m = Math.floor((etaSeconds % 3600) / 60);
  return h > 0 ? `ETA ${h}h ${m}m` : `ETA ${m}m`;
}

function initials(name) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() || '')
    .join('');
}

function hasValidLocation(runner) {
  return (
    runner &&
    runner.hasLocation !== false &&
    Number.isFinite(runner.displayLat) &&
    Number.isFinite(runner.displayLon)
  );
}

function removeRunner(runnerId) {
  runnersById.delete(runnerId);
  if (markers.has(runnerId)) {
    markers.get(runnerId).remove();
    markers.delete(runnerId);
  }
  if (rawMarkers.has(runnerId)) {
    rawMarkers.get(runnerId).remove();
    rawMarkers.delete(runnerId);
  }
  if (selectedRunnerId === runnerId) {
    selectedRunnerId = null;
  }
}

function upsertRunner(runner) {
  runnersById.set(runner.runnerId, runner);

  if (!hasValidLocation(runner)) {
    return;
  }

  const pos = [runner.displayLat, runner.displayLon];
  const label = `${runner.name} · ${runner.distanceKm.toFixed(1)}k`;
  const icon = L.divIcon({
    className: '',
    html: `<div class="runner-marker-pin" style="background:${runner.color}">${label}</div>`,
    iconSize: [110, 28],
    iconAnchor: [55, 14],
  });

  if (markers.has(runner.runnerId)) {
    const m = markers.get(runner.runnerId);
    m.setLatLng(pos);
    m.setIcon(icon);
  } else {
    const m = L.marker(pos, { icon }).addTo(map);
    m.on('click', () => focusRunner(runner.runnerId));
    markers.set(runner.runnerId, m);
  }

  if (Number.isFinite(runner.rawLat) && Number.isFinite(runner.rawLon)) {
    const rawPos = [runner.rawLat, runner.rawLon];
    if (rawMarkers.has(runner.runnerId)) {
      rawMarkers.get(runner.runnerId).setLatLng(rawPos);
    } else {
      const rawM = L.circleMarker(rawPos, {
        radius: 5,
        color: '#ffffff',
        weight: 1.5,
        fillColor: runner.color,
        fillOpacity: 0.65,
      });
      if (showRawGps) rawM.addTo(map);
      rawMarkers.set(runner.runnerId, rawM);
    }
  }

  if (selectedRunnerId === runner.runnerId) {
    map.panTo(pos, { animate: true });
  }
}

function applySnapshot(runners) {
  const incomingIds = new Set(runners.map((r) => r.runnerId));
  for (const existingId of Array.from(runnersById.keys())) {
    if (!incomingIds.has(existingId)) {
      removeRunner(existingId);
    }
  }
  for (const r of runners) {
    upsertRunner(r);
  }
  renderRunnerList();
}

function focusRunner(runnerId) {
  selectedRunnerId = runnerId;
  const r = runnersById.get(runnerId);
  if (hasValidLocation(r)) {
    map.setView([r.displayLat, r.displayLon], 15, { animate: true });
  }
  renderRunnerList();
}

function renderRunnerList() {
  const list = Array.from(runnersById.values()).sort((a, b) => {
    const aHas = hasValidLocation(a);
    const bHas = hasValidLocation(b);
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && bHas) return b.distanceKm - a.distanceKm;
    return a.name.localeCompare(b.name);
  });
  runnerCountEl.textContent = String(list.length);

  if (list.length === 0) {
    runnerListEl.innerHTML = `
      <div class="empty-state">
        No runners on the course yet.<br />
        Tap <strong>Share Location</strong> above to allow GPS access and track your movement live.
      </div>`;
    return;
  }

  runnerListEl.innerHTML = list
    .map((r) => {
      const selectedClass = r.runnerId === selectedRunnerId ? 'selected' : '';
      const hasLoc = hasValidLocation(r);
      const modeTag = r.interpolated ? 'estimated' : 'live';
      const eta = formatEta(r.etaSeconds);
      const metaText = hasLoc
        ? `Updated ${formatAge(r.ageSeconds)} · ${modeTag}${eta ? ` · ${eta}` : ''}`
        : 'Waiting for location…';
      const distanceText = hasLoc ? `${r.distanceKm.toFixed(2)} km` : '-- km';
      const paceText = hasLoc ? formatPace(r.paceSecPerKm) : 'Locating…';
      return `
        <div class="runner-card ${selectedClass}" data-id="${r.runnerId}">
          <div class="runner-dot" style="background:${r.color}">${initials(r.name)}</div>
          <div class="runner-main">
            <div class="runner-name">
              <span>${r.name}</span>
              ${r.bib ? `<span class="runner-bib">#${r.bib}</span>` : ''}
            </div>
            <div class="runner-meta">${metaText}</div>
          </div>
          <div class="runner-stats">
            <div class="runner-km">${distanceText}</div>
            <div class="runner-pace">${paceText}</div>
          </div>
        </div>`;
    })
    .join('');

  for (const card of runnerListEl.querySelectorAll('.runner-card')) {
    card.addEventListener('click', () => focusRunner(card.dataset.id));
  }
}

async function initRoute() {
  const res = await fetch('/api/route');
  const route = await res.json();
  const openMaps = Array.isArray(route.openMaps) && route.openMaps.length > 0 ? route.openMaps : [route];

  if (openMaps.length > 1) {
    routeNameEl.textContent = `${openMaps.map((m) => m.distanceLabel || `${m.totalKm}k`).join(' · ')} (${openMaps.length} maps)`;
  } else {
    routeNameEl.textContent = `${route.name} (${route.totalKm} km)`;
  }

  const group = L.featureGroup();
  for (const m of openMaps) {
    if (!Array.isArray(m.points) || m.points.length < 2) continue;
    const line = L.polyline(m.points, {
      color: m.color || '#ff4d00',
      weight: m.isPrimary ? 5 : 4,
      opacity: m.isPrimary ? 0.9 : 0.78,
    }).bindTooltip(`${m.name} (${m.distanceLabel || `${m.totalKm}k`})`, { sticky: true });
    line.addTo(group);
  }
  routeLayer = group.addTo(map);

  if (route.points.length > 0) {
    const startIcon = L.divIcon({
      className: '',
      html: `<div class="km-marker" style="border-color:#22c55e">START</div>`,
      iconSize: [44, 20],
      iconAnchor: [22, 10],
    });
    L.marker(route.points[0], { icon: startIcon }).addTo(map);
  }

  let nextKm = 2;
  for (let i = 1; i < route.cumulativeMeters.length; i++) {
    const km = route.cumulativeMeters[i] / 1000;
    if (km >= nextKm) {
      const kmIcon = L.divIcon({
        className: '',
        html: `<div class="km-marker">${nextKm}k</div>`,
        iconSize: [28, 18],
        iconAnchor: [14, 9],
      });
      L.marker(route.points[i], { icon: kmIcon, interactive: false }).addTo(map);
      nextKm += 2;
    }
  }

  map.fitBounds(routeLayer.getBounds(), { padding: [40, 80] });
}

function connectStream() {
  const es = new EventSource('/api/stream');

  es.onopen = () => {
    badgeEl.textContent = 'Live';
    badgeEl.className = 'badge badge-live';
  };

  es.onerror = () => {
    badgeEl.textContent = 'Reconnecting…';
    badgeEl.className = 'badge badge-connecting';
  };

  es.addEventListener('snapshot', (ev) => {
    const data = JSON.parse(ev.data);
    applySnapshot(data.runners);
  });

  es.addEventListener('tick', (ev) => {
    const data = JSON.parse(ev.data);
    applySnapshot(data.runners);
  });

  es.addEventListener('runner_update', (ev) => {
    const runner = JSON.parse(ev.data);
    upsertRunner(runner);
    renderRunnerList();
  });
}

initRoute().then(connectStream);
