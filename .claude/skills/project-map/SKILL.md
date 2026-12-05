---
name: project-map
description: Map of quick-mobinoave (MAVE bus tracking PWA) — stack, files, features with file:line, API, storage keys, conventions. Load before working on any feature in this repo.
---

# quick-mobinoave map

## Stack / run
- Static site: HTML + CSS + vanilla JS globals (no modules, no build, no tests). Bootstrap 5.3.2 (CDN), Leaflet 1.9.4 lazy-loaded (`js/geo.js` loadLeaflet).
- Local: `python3 -m http.server 8000` (geolocation needs localhost/HTTPS).
- Branches: `dev` = work, published at `/quick-mobinoave/dev/` ([DEV] title, shares localStorage with prod); `main` = production at the root (merge from dev via PR).
- CI/CD: `.github/workflows/ci-cd.yml`. Every push to `main` or `dev` deploys both branches into one Pages site. Push runs check (node --check, manifest JSON, referenced files exist), then deploys to Pages (source: GitHub Actions) and smoke tests the live site. PRs run check only.
- Cache busting is automatic: deploy rewrites `?v=N` → `?v=<short sha>` in the published `index.html`. Don't bump by hand.
- Manual QA checklist: `DEPLOYMENT.md:26-51`.

## Files
- `index.html` — single page: tabs, views, alert + favorite modals, script order.
- `js/api.js` — MaveAPI client (base `https://mave.elevensystems.pt/api`, unofficial).
- `js/app.js` — main controller: init, tabs, stop search/list, line filter, stop detail, favorites UI, route cards.
- `js/storage.js` — localStorage (favorites max 20, alerts max 10), cookie migration.
- `js/geo.js` — GPS + fallbacks, Portuguese error text, distance, polyline decode, Leaflet loader.
- `js/nearby.js` — "Perto" tab: locate, radius, list + map, manual map pick.
- `js/stopmap.js` — small map on every stop page. `js/busmap.js` — live map of one line.
- `js/livemap.js` — "Mapa" tab, all buses. `js/lines.js` — "Linhas" tab. `js/settings.js` — "Definições" tab.
- `js/alerts.js` — arrival alerts, Web Audio sounds, notifications, wake lock.
- `sw.js` — notification click only (no fetch/offline cache). `css/style.css` — all styles.

## Entry
- `App.init()` on DOMContentLoaded (`app.js:1000`): loads stops/routes, registers sw, `Alerts.init()`, deep link `?stop=<id>` (`app.js:51-56`).

## Features
- Search/list: `app.js:228` onSearchInput (typing a line number jumps to line), `:284` applyFilters, `:344` renderStops.
- Line filter: `app.js:248`, `api.js:92` getRouteStops.
- Stop detail, 20s refresh: `app.js:642` loadStopDetails, `:707` refresh, `:773` renderRoutes; stop map at `:693`.
- Favorites: `storage.js:6-175`, `app.js:402-592`, `settings.js:100-133`.
- Alerts (2–30 min, poll 30s, expire 3h): `alerts.js` — dialog `:159`, save `:201`, poll `:273`, fire `:324`, SW notify `:342`. Only fire while app open.
- Alert sounds (beep/chime/bell/siren/none): `alerts.js:17-71`; pickers `index.html:217-221` and `:147-151`.
- Line bus map: `busmap.js:20` open, `:89` update.
- Mapa tab: `livemap.js` refresh `:142`, route lookup cache 2min `:179`, draw `:244`, chips `:326`.
- Nearby: `nearby.js:111` locate; radius 200m–5km (default 2km); list `:338`; map `:384-480`.
- GPS chain: `geo.js:15-40` (high-accuracy 12s → network 10s; code 1 fails fast). Errors `geo.js:86-113` (Chrome-Android note `:92`).
- Manual pick fallback: `nearby.js:137-150`, pickOnMap `:199`, setManualPosition `:255`.
- Offline banner: `app.js:979-1013`.

## API / storage
- Endpoints (`api.js`): `/stops`, `/stops/{id}/routes`, `/routes?active=true&passengerInfo=true`, `/routes/{id}`, `/locations[?routeId=]`, `/locations/{vehicleId}`.
- Tiles: OpenStreetMap.
- localStorage: `mave_favorites`, `mave_alerts`, `mave_alert_minutes`, `mave_alert_sound`, `mave_nearby_radius`, `mave_nearby_manual` (`storage.js:15` APP_KEYS).

## Conventions
- UI text pt-PT; code/comments English.
- Modules are global objects (`window.App`, `Geo`, …); script load order matters.
- Escape HTML with `App.escapeHTML` (`app.js:970`); inline onclick uses globals.
- Clear intervals when leaving views; pause on `visibilitychange`.

## User rules
- Edit files only. No git. Ask before any Bash/shell command.
