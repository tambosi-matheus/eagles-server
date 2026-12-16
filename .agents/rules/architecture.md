# Architecture Rules: Small-Team MVVM (No Over-Engineering)

These rules keep **Eagles Run Club** easy to read, test, and evolve without enterprise ceremony.

## 1. Three Clean Layers

1. **Model (`public/mvvm/*-model.js`, `src/*.js`)**
   - Owns data shapes, HTTP `fetch()` calls, and `localStorage` persistence.
   - **Never** touches `document`, `window.alert`, or DOM elements.
   - Throws plain `Error` objects with user-friendly messages on failure.

2. **ViewModel (`public/mvvm/*-viewmodel.js`)**
   - Owns screen state (plain JS object) and user actions/commands (`load()`, `subscribe()`, `addDevice()`, `startGps()`).
   - Calls the Model and notifies subscribers via a tiny `subscribe(listener)` callback whenever state changes.
   - **Never** queries the DOM (`document.getElementById`, `querySelector`) or builds HTML strings.
   - Must be importable and testable in plain Node.js without a browser.

3. **View (`public/*.html`, `public/app.js`, `public/runs.js`, `public/devices.js`)**
   - Thin rendering and event-wiring layer: subscribes to the ViewModel, renders DOM/Leaflet updates, and forwards button/form clicks to ViewModel methods.
   - **Never** calls `fetch()` directly or duplicates business rules.

## 2. Skip Over-Engineering

- **No heavy frameworks or state libraries** (no Redux, RxJS, MobX, DI containers, or code generators). Plain ES modules (`type="module"`) and a ~15-line `BaseViewModel` are enough.
- **One ViewModel per screen** (`LiveViewModel`, `RunsViewModel`, `DevicesViewModel`), not one per button.
- **No premature abstractions**: only extract a shared helper when 2+ screens actually use it (like `api-model.js`).
- **Keep files concise and readable**: prefer straightforward `async/await` and flat state objects over deeply nested patterns.
