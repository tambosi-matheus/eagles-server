/**
 * Minimal reactive base class for ViewModels (~15 lines, zero dependencies).
 */
export class BaseViewModel {
  constructor(initialState) {
    this.state = { ...initialState };
    this._listeners = new Set();
  }

  subscribe(listener) {
    this._listeners.add(listener);
    listener(this.state);
    return () => this._listeners.delete(listener);
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    for (const fn of this._listeners) {
      fn(this.state);
    }
  }
}
