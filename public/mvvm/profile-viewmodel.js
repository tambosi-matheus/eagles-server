import { BaseViewModel } from './base-viewmodel.js';
import { ApiModel } from './api-model.js';

/**
 * ViewModel for /profile (User profile, stats, display name edit, sign out).
 */
export class ProfileViewModel extends BaseViewModel {
  constructor({ api = ApiModel } = {}) {
    super({
      user: null,
      deviceCount: 0,
      subscribedRunCount: 0,
      saving: false,
      savedMessage: '',
      error: '',
      unauthorized: false,
    });
    this.api = api;
  }

  async load() {
    try {
      const [meData, devData, runsData] = await Promise.all([
        this.api.getMe(),
        this.api.getMyDevices(),
        this.api.getRuns(),
      ]);
      const subscribedRunCount = (runsData.runs || []).filter((r) => r.subscribed).length;
      this.setState({
        user: meData.user,
        deviceCount: (devData.devices || []).length,
        subscribedRunCount,
        error: '',
        unauthorized: false,
      });
    } catch (err) {
      if (err.status === 401) {
        this.setState({ unauthorized: true });
        return;
      }
      this.setState({ error: err.message || 'Could not load profile.' });
    }
  }

  async saveDisplayName(displayName) {
    this.setState({ saving: true, error: '', savedMessage: '' });
    try {
      const data = await this.api.updateMe({ displayName });
      this.setState({
        user: data.user,
        saving: false,
        savedMessage: 'Profile updated',
      });
      return true;
    } catch (err) {
      this.setState({
        saving: false,
        error: err.message || 'Could not update profile.',
      });
      return false;
    }
  }

  async logout() {
    await this.api.logout().catch(() => {});
  }
}
