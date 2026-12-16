import { BaseViewModel } from './base-viewmodel.js';
import { ApiModel, LocalDeviceStore } from './api-model.js';

/**
 * ViewModel for /devices (My Devices + ADM Route Session clock).
 */
export class DevicesViewModel extends BaseViewModel {
  constructor({ api = ApiModel, deviceStore = LocalDeviceStore } = {}) {
    super({
      user: null,
      devices: [],
      thisPhoneId: deviceStore.peekPhoneDeviceId(),
      routeSession: { started: false, startedAt: null },
      error: '',
      unauthorized: false,
    });
    this.api = api;
    this.deviceStore = deviceStore;
  }

  async load() {
    try {
      const [meData, devData, runnersData] = await Promise.all([
        this.api.getMe(),
        this.api.getMyDevices(),
        this.api.getRunners(),
      ]);
      this.setState({
        user: meData.user,
        devices: devData.devices || [],
        thisPhoneId: this.deviceStore.peekPhoneDeviceId(),
        routeSession: runnersData.routeSession || { started: false, startedAt: null },
        error: '',
        unauthorized: false,
      });
    } catch (err) {
      if (err.status === 401) {
        this.setState({ unauthorized: true });
        return;
      }
      this.setState({ error: err.message || 'Could not load devices.' });
    }
  }

  async registerThisPhone() {
    try {
      const deviceId = this.deviceStore.getPhoneDeviceId();
      const data = await this.api.saveMyDevice({
        deviceId,
        label: 'This Phone',
        shownName: this.state.user?.displayName || 'Runner',
        color: '#ff4d00',
      });
      this.setState({
        devices: data.devices || [],
        thisPhoneId: deviceId,
        error: '',
      });
    } catch (err) {
      this.setState({ error: err.message || 'Could not register this phone.' });
    }
  }

  async addDevice({ label, shownName, bib, color }) {
    try {
      const data = await this.api.saveMyDevice({ label, shownName, bib, color });
      this.setState({ devices: data.devices || [], error: '' });
      return true;
    } catch (err) {
      this.setState({ error: err.message || 'Could not add device.' });
      return false;
    }
  }

  async removeDevice(deviceId) {
    try {
      const data = await this.api.deleteMyDevice(deviceId);
      this.setState({ devices: data.devices || [], error: '' });
    } catch (err) {
      this.setState({ error: err.message || 'Could not remove device.' });
    }
  }

  async setTracking(action) {
    try {
      const data = await this.api.setTracking(action);
      if (data.routeSession) {
        this.setState({ routeSession: data.routeSession, error: '' });
      }
    } catch (err) {
      this.setState({ error: err.message || 'Could not update route tracking.' });
    }
  }

  async logout() {
    await this.api.logout().catch(() => {});
  }
}
