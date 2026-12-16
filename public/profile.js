import { ProfileViewModel } from './mvvm/profile-viewmodel.js';

const vm = new ProfileViewModel();

const alertBoxEl = document.getElementById('alert-box');
const okBoxEl = document.getElementById('ok-box');
const avatarEl = document.getElementById('profile-avatar');
const displayNameEl = document.getElementById('profile-display-name');
const rolePillEl = document.getElementById('profile-role-pill');
const usernameEl = document.getElementById('profile-username');
const statRunsEl = document.getElementById('stat-runs');
const statDevicesEl = document.getElementById('stat-devices');
const formEl = document.getElementById('profile-edit-form');
const inputDisplayName = document.getElementById('input-display-name');
const btnSave = document.getElementById('btn-save-profile');
const btnSignout = document.getElementById('btn-signout');

let hydratedName = false;

function initials(name) {
  return String(name || '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() || '')
    .join('');
}

function render(state) {
  if (state.unauthorized) {
    window.location.href = '/login?next=/profile';
    return;
  }

  alertBoxEl.textContent = state.error || '';
  alertBoxEl.classList.toggle('hidden', !state.error);

  okBoxEl.textContent = state.savedMessage || '';
  okBoxEl.classList.toggle('hidden', !state.savedMessage);

  btnSave.disabled = state.saving;
  btnSave.textContent = state.saving ? 'Saving…' : 'Save Changes';

  if (state.user) {
    avatarEl.textContent = initials(state.user.displayName || state.user.username);
    displayNameEl.textContent = state.user.displayName || state.user.username;
    usernameEl.textContent = `@${state.user.username}`;
    rolePillEl.textContent = state.user.role === 'admin' ? 'ADM' : 'Runner';
    if (!hydratedName) {
      inputDisplayName.value = state.user.displayName || '';
      hydratedName = true;
    }
  }

  statRunsEl.textContent = String(state.subscribedRunCount);
  statDevicesEl.textContent = String(state.deviceCount);
}

vm.subscribe(render);

formEl.addEventListener('submit', (ev) => {
  ev.preventDefault();
  vm.saveDisplayName(inputDisplayName.value.trim());
});

btnSignout.addEventListener('click', async () => {
  await vm.logout();
  window.location.href = '/login?next=/';
});

vm.load();
