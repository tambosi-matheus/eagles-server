import { BaseViewModel } from './base-viewmodel.js';
import { ApiModel, LocalDeviceStore } from './api-model.js';

/**
 * ViewModel for /runs (and /join/:code).
 * Owns runs list, ADM run creation, QR invite modal, and user subscription state.
 */
export class RunsViewModel extends BaseViewModel {
  constructor({ api = ApiModel, deviceStore = LocalDeviceStore } = {}) {
    super({
      user: null,
      runs: [],
      devices: [],
      maps: [],
      error: '',
      unauthorized: false,
      activeSubRun: null,
      activeQrRun: null,
    });
    this.api = api;
    this.deviceStore = deviceStore;
  }

  async load() {
    try {
      const [meData, runsData, devData, mapsData] = await Promise.all([
        this.api.getMe(),
        this.api.getRuns(),
        this.api.getMyDevices(),
        this.api.getMaps(),
      ]);
      this.setState({
        user: meData.user,
        runs: runsData.runs || [],
        devices: devData.devices || [],
        maps: mapsData.maps || [],
        error: '',
        unauthorized: false,
      });
    } catch (err) {
      if (err.status === 401) {
        this.setState({ unauthorized: true });
        return;
      }
      this.setState({ error: err.message || 'Could not load runs.' });
    }
  }

  async openByInviteCode(code) {
    try {
      const data = await this.api.getRunByCode(code);
      this.setState({ error: '', activeSubRun: data.run });
      return data.run;
    } catch (err) {
      this.setState({ error: err.message || `Run code "${code}" not found.` });
      return null;
    }
  }

  openSubscribe(runId) {
    const run = this.state.runs.find((r) => r.id === runId) || null;
    this.setState({ activeSubRun: run, error: '' });
  }

  closeSubscribe() {
    this.setState({ activeSubRun: null });
  }

  openQr(runId) {
    const run = this.state.runs.find((r) => r.id === runId) || null;
    this.setState({ activeQrRun: run });
  }

  closeQr() {
    this.setState({ activeQrRun: null });
  }

  async quickAddThisPhone({ shownName, color }) {
    const deviceId = this.deviceStore.getPhoneDeviceId();
    const data = await this.api.saveMyDevice({
      deviceId,
      label: 'This Phone',
      shownName: shownName || this.state.user?.displayName || 'Runner',
      color: color || '#ff4d00',
    });
    this.setState({ devices: data.devices || this.state.devices });
    return deviceId;
  }

  async saveSubscription({ runId, shownName, bib, color, deviceIds }) {
    try {
      await this.api.subscribeRun({ runId, shownName, bib, color, deviceIds });
      this.setState({ activeSubRun: null, error: '' });
      await this.load();
    } catch (err) {
      this.setState({ error: err.message || 'Could not save subscription.' });
    }
  }

  async unsubscribe(runId) {
    try {
      await this.api.unsubscribeRun(runId);
      await this.load();
    } catch (err) {
      this.setState({ error: err.message || 'Could not unsubscribe.' });
    }
  }

  async createRun(payload) {
    try {
      const data = await this.api.createRun(payload);
      await this.load();
      this.setState({ activeQrRun: data.run || null, error: '' });
      return data.run;
    } catch (err) {
      this.setState({ error: err.message || 'Could not create run.' });
      return null;
    }
  }

  async toggleBanner(runId, bannerActive) {
    try {
      await this.api.toggleRunBanner(runId, bannerActive);
      await this.load();
    } catch (err) {
      this.setState({ error: err.message || 'Could not update banner.' });
    }
  }

  async selectActiveRun(runId) {
    try {
      await this.api.selectRun(runId);
      await this.load();
    } catch (err) {
      this.setState({ error: err.message || 'Could not switch active run.' });
    }
  }

  async logout() {
    await this.api.logout().catch(() => {});
  }
}
