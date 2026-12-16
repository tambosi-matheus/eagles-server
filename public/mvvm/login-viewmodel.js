import { BaseViewModel } from './base-viewmodel.js';
import { ApiModel, LocalDeviceStore } from './api-model.js';

/**
 * ViewModel for /login pipeline:
 * Step 1: Sign In or Create Account (with QR invite context if coming from /join/:code)
 * Step 2: Quick Phone & GPS Onboarding after creating an account
 */
export class LoginViewModel extends BaseViewModel {
  constructor({ api = ApiModel, deviceStore = LocalDeviceStore, nextUrl = '/' } = {}) {
    const safeNext =
      typeof nextUrl === 'string' && nextUrl.startsWith('/') && !nextUrl.startsWith('//')
        ? nextUrl
        : '/';
    const joinMatch = safeNext.match(/^\/join\/([^/?#]+)/);
    super({
      step: 'auth', // 'auth' | 'onboarding' | 'done'
      tab: 'login', // 'login' | 'register'
      nextUrl: safeNext,
      inviteCode: joinMatch ? decodeURIComponent(joinMatch[1]) : null,
      user: null,
      busy: false,
      error: '',
    });
    this.api = api;
    this.deviceStore = deviceStore;
  }

  async checkExistingSession() {
    try {
      const data = await this.api.getMe();
      if (data?.authenticated && data.user) {
        this.setState({ user: data.user, step: 'done' });
        return true;
      }
    } catch {
      // Not signed in yet
    }
    return false;
  }

  setTab(tab) {
    this.setState({ tab: tab === 'register' ? 'register' : 'login', error: '' });
  }

  async signIn({ username, password }) {
    this.setState({ busy: true, error: '' });
    try {
      const data = await this.api.login({ username, password });
      this.setState({ busy: false, user: data.user || null, step: 'done' });
      return true;
    } catch (err) {
      this.setState({ busy: false, error: err.message || 'Invalid credentials.' });
      return false;
    }
  }

  async register({ displayName, username, password }) {
    this.setState({ busy: true, error: '' });
    try {
      const data = await this.api.register({ displayName, username, password });
      this.setState({
        busy: false,
        user: data.user || null,
        step: 'onboarding',
        error: '',
      });
      return true;
    } catch (err) {
      this.setState({ busy: false, error: err.message || 'Could not create account.' });
      return false;
    }
  }

  async completeOnboarding({ registerPhone = true } = {}) {
    this.setState({ busy: true, error: '' });
    try {
      if (registerPhone) {
        const deviceId = this.deviceStore.getPhoneDeviceId();
        const displayName = this.state.user?.displayName || 'Runner';
        await this.api.saveMyDevice({
          deviceId,
          label: 'This Phone',
          shownName: displayName,
          color: '#ff4d00',
        });
        this.deviceStore.saveProfile({
          runnerId: deviceId,
          name: displayName,
          bib: '',
          color: '#ff4d00',
        });
      }
      this.setState({ busy: false, step: 'done' });
      return true;
    } catch (err) {
      this.setState({ busy: false, error: err.message || 'Could not register phone.' });
      return false;
    }
  }
}
