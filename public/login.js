import { LoginViewModel } from './mvvm/login-viewmodel.js';

const params = new URLSearchParams(window.location.search);
const vm = new LoginViewModel({ nextUrl: params.get('next') || '/' });

const inviteBannerEl = document.getElementById('invite-banner');
const errorBoxEl = document.getElementById('error-box');
const stepAuthEl = document.getElementById('step-auth');
const stepOnboardingEl = document.getElementById('step-onboarding');
const tabLogin = document.getElementById('tab-login');
const tabRegister = document.getElementById('tab-register');
const loginForm = document.getElementById('login-form');
const registerForm = document.getElementById('register-form');
const btnLoginSubmit = document.getElementById('btn-login-submit');
const btnRegSubmit = document.getElementById('btn-reg-submit');
const btnOnboardPhone = document.getElementById('btn-onboard-phone');
const btnOnboardSkip = document.getElementById('btn-onboard-skip');

function render(state) {
  if (state.step === 'done') {
    window.location.href = state.nextUrl;
    return;
  }

  if (state.inviteCode) {
    inviteBannerEl.textContent = `Sign in or create an account to subscribe to run ${state.inviteCode}`;
    inviteBannerEl.classList.remove('hidden');
  }

  errorBoxEl.textContent = state.error || '';
  errorBoxEl.classList.toggle('hidden', !state.error);

  const isAuth = state.step === 'auth';
  stepAuthEl.classList.toggle('hidden', !isAuth);
  stepOnboardingEl.classList.toggle('hidden', isAuth);

  tabLogin.classList.toggle('active', state.tab === 'login');
  tabRegister.classList.toggle('active', state.tab === 'register');
  loginForm.classList.toggle('hidden', state.tab !== 'login');
  registerForm.classList.toggle('hidden', state.tab !== 'register');

  btnLoginSubmit.disabled = state.busy;
  btnRegSubmit.disabled = state.busy;
  btnOnboardPhone.disabled = state.busy;
  btnOnboardSkip.disabled = state.busy;
}

vm.subscribe(render);

tabLogin.addEventListener('click', () => vm.setTab('login'));
tabRegister.addEventListener('click', () => vm.setTab('register'));

loginForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  vm.signIn({
    username: document.getElementById('login-username').value.trim(),
    password: document.getElementById('login-password').value,
  });
});

registerForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  vm.register({
    displayName: document.getElementById('reg-name').value.trim(),
    username: document.getElementById('reg-username').value.trim(),
    password: document.getElementById('reg-password').value,
  });
});

btnOnboardPhone.addEventListener('click', async () => {
  if ('geolocation' in navigator) {
    navigator.geolocation.getCurrentPosition(
      () => {},
      () => {},
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }
  await vm.completeOnboarding({ registerPhone: true });
});

btnOnboardSkip.addEventListener('click', () => {
  vm.completeOnboarding({ registerPhone: false });
});

vm.checkExistingSession();
