# MAVE Bus Tracking - Deployment Guide

🌐 **Live site**: https://pedromaia.github.io/quick-mobinoave/
📦 **Repository**: https://github.com/PedroMaia/quick-mobinoave

The app is a static site (HTML/CSS/JS, no build step) hosted on **GitHub Pages**.
Deploys run through the **CI/CD** workflow (`.github/workflows/ci-cd.yml`):

### Branches

| Branch | Purpose | URL |
|---|---|---|
| `dev` | Day-to-day work. Commit and push here. | https://pedromaia.github.io/quick-mobinoave/dev/ (tab title starts with `[DEV]`) |
| `main` | Production: what's live. Only changes through a pull request **dev → main**. | https://pedromaia.github.io/quick-mobinoave/ |

```
work on dev → commit → push dev → CI check + deploy → test on /dev/
            → PR dev → main → CI check → merge → CI check + deploy → live
```

| Event | What runs |
|---|---|
| Push to `dev` or `main` | **check** (JS syntax, manifest JSON, referenced files exist) → **deploy** both branches (`main` at the root, `dev` at `/dev/`) → smoke test of both URLs |
| Pull request to `main` | **check** only |

Every deploy rebuilds both branches from their latest commit, so pushing `dev` never changes the live site.

> **Dev and live share storage.** Both are on `pedromaia.github.io`, so favorites, alerts and settings (localStorage) are shared. If `dev` changes a storage format, prod reads the same keys, so test carefully.
| Actions → CI/CD → *Run workflow* | Same as a push to `main` (manual redeploy) |

If **check** fails, nothing is deployed and the live site stays on the last good version.
Only the public files are published: `index.html`, `sw.js`, `manifest.webmanifest`, `css/`, `js/`, `icons/`.

---

## Step 1 — Prerequisites

- `git` installed and configured (`git config user.name` / `user.email`)
- Push access to the GitHub repository
- Python 3 (only for the local test server)

## Step 2 — Run locally

```bash
cd quick-mobinoave
python3 -m http.server 8000
```

Open http://localhost:8000 in your browser. Stop the server with `Ctrl+C`.

## Step 3 — Test before deploying

Go through this checklist locally (use DevTools → responsive mode at ~375px for mobile):

- [ ] Stop list loads (~2500 stops)
- [ ] Search by stop name works
- [ ] Bus line dropdown lists the lines (e.g. `100 – CIRCULAR SANTO TIRSO`)
- [ ] Selecting a line shows only its stops, in route order, with a stop count
- [ ] Typing a bus number (e.g. `100`) in the search box selects that line
- [ ] `✕` clears the line filter
- [ ] Opening a stop and going back keeps the line filter
- [ ] ☆ on a stop adds it to **Favoritos**; ★ removes it
- [ ] Favorites survive a page reload
- [ ] Live countdowns appear (during service hours) and refresh every 20s
- [ ] Page load does not request Leaflet (DevTools → Network)
- [ ] **Perto de mim** asks for location, then shows the map, a 2 km circle and the nearby stops sorted by distance (fake a location in DevTools → Sensors, e.g. Guimarães `41.4425, -8.2918`)
- [ ] Moving the radius slider updates the label immediately and the list/map/count smoothly
- [ ] Opening a stop from the nearby list or a map popup, then **← Voltar**, returns to **Perto de mim**
- [ ] Denying location shows an error with **Tentar novamente** and **Escolher no mapa**; the **Paragens** tab still works
- [ ] **Escolher no mapa** → tap the map: blue dot, circle, list and count appear for that point; after a reload it's reused with a warning line
- [ ] In a stop, **🔔 Avisar-me** opens the dialog; **Ativar alerta** asks for notification permission and shows the alert in **Alertas ativos**
- [ ] An alert with minutes ≥ the live countdown fires right away (notification + banner + beep), then disappears from the bar
- [ ] Tapping the notification opens that stop; ✕ in the bar cancels an alert
- [ ] **🗺️ Ver no mapa** (lines with live buses) shows the stop, the route line and the bus, and the bus moves on each 20s refresh
- [ ] DevTools → Application → Service workers shows `sw.js` activated; Manifest shows no errors
- [ ] No errors in the DevTools console

## Step 4 — Commit your changes

> **No `?v=` bump needed.** On deploy, CI replaces every `?v=N` in `index.html` with the commit hash, so visitors always get matching JS/CSS. The numbers in the repo are only used locally.

```bash
git status                     # review what changed
git add index.html js/ css/ icons/ sw.js manifest.webmanifest README.md DEPLOYMENT.md .github/
git commit -m "Describe your change"
```

Commit on `dev` (`git switch dev` first if you're not on it).

## Step 5 — Push and release

```bash
git push origin dev            # CI checks, then updates the dev page
```

Test it on https://pedromaia.github.io/quick-mobinoave/dev/. When it's ready to go live:

1. On GitHub → **Pull requests** → **New** → base `main` ← compare `dev` → **Create**
2. Wait for **check** to go green on the PR → **Merge**
3. The merge pushes to `main`, which deploys (Step 7)

Then bring `dev` up to date: `git switch dev && git pull origin main`.

Optional but recommended: **Settings → Branches → Add rule** for `main`: *Require a pull request* and *Require status checks* → **check**. This stops direct pushes to `main` that skip the checks.

## Step 6 — One-time GitHub Pages setup (only if not done yet)

1. Open the repository on GitHub → **Settings** → **Pages**
2. **Source**: **GitHub Actions** (not *Deploy from a branch*)
3. Tick **Enforce HTTPS**. The **Perto de mim** tab needs HTTPS: browsers block location on `http://`

## Step 7 — Confirm the deploy

1. On GitHub, open the **Actions** tab → latest **CI/CD** run
2. Wait for **check** and **deploy** to go green (usually 1–2 minutes). The deploy job's last step already checks that the live site serves the new version.
3. Open https://pedromaia.github.io/quick-mobinoave/ (View source: the script tags show `?v=<commit hash>`)
4. Hard refresh to bypass the cache: **Cmd+Shift+R** (macOS) / **Ctrl+Shift+R** (Windows/Linux)
5. Quickly repeat the key checks from Step 3 on the live site (desktop and phone)
6. On a phone, open **Perto de mim**, allow location and confirm the map tiles, your blue dot and the nearby stops appear

## Arrival alerts — how they work on a phone

The site has no server, so alerts are checked **by the open app** every 30 seconds.

1. **Install the app**: Chrome menu ⋮ → **Add to Home screen** / **Install app**. An installed app is less likely to be paused by Android.
2. Open a stop → **🔔 Avisar-me** on your line → pick the minutes → **Ativar alerta** → allow notifications.
3. **Keep the app open.** You can lock the screen, but if the app stays in the background for a long time Android may pause it and the alert won't fire.
4. Optional: **Manter ecrã ligado** in the *Alertas ativos* bar keeps the screen on (and the app awake) while you wait.
5. Each alert warns **once** and then switches off. Forgotten alerts expire after 3 hours.

## Step 8 — Rollback (if something breaks)

```bash
git log --oneline              # find the bad commit
git revert <commit-sha>        # on dev: creates a commit that undoes it
git push origin dev            # then PR dev → main and merge to redeploy
```

## Troubleshooting

| Problem | Fix |
|---|---|
| Site shows 404 | Check Step 6: Pages source is **GitHub Actions**, and the last CI/CD run deployed |
| CI/CD **check** failed | Open the run: it names the JS file with a syntax error or the missing file referenced in `index.html`/manifest. Fix, commit, push |
| **deploy** fails with "Pages not enabled" / 404 | Pages source is still *Deploy from a branch*. Switch it to **GitHub Actions** (Step 6) and re-run |
| Old version still showing | Hard refresh, or wait a few minutes for the GitHub CDN cache |
| "Erro de conexão" / no stops | The MAVE API (`https://mave.elevensystems.pt/api`) may be down. Test it directly in the browser |
| Bus line dropdown missing | `/routes` request failed. The rest of the app still works, so reload later |
| Deploy failed in Actions | Open the failed run for details, fix, commit and push again |
| Location never asked / "Permissão negada" | iPhone: Settings → Privacy → Location Services → Safari Websites → *While Using*. Chrome: 🔒 icon in the address bar → Location → Allow. Then tap **Tentar novamente** |
| Android: "Não foi possível determinar a sua localização" | Turn on device location (swipe down → **Localização**), and in Settings → Location → Location services enable **Google Location Accuracy** so Wi-Fi/network location works indoors. Then tap **Tentar novamente** |
| Google Maps **app** finds you, but Chrome / the site doesn't ("O site tem permissão, mas o Chrome não está a receber a localização") | Android is blocking Chrome itself: Settings → Apps → **Chrome** → Permissions → **Location** → *Allow only while using the app*, and turn on **Use precise location**. In Chrome: ⋮ → Settings → Site settings → **Location** on, and `pedromaia.github.io` not under *Blocked*. Then tap **Tentar novamente** |
| Google Maps can't find you either | The phone isn't giving any app a location (setting or hardware). Tap **🗺️ Escolher no mapa** and tap where you are; the app remembers it and uses it whenever GPS fails |
| Map is grey (no tiles) | OpenStreetMap tiles are blocked by an ad blocker, or you're offline. The stop list still works |
| Map doesn't appear at all | The jsdelivr CDN (Leaflet) is unreachable. The stop list still works without the map |
| Tabs don't work after a deploy | Stale cached JS: hard refresh. View source should show `?v=<commit hash>`; if it shows plain numbers, the site isn't deployed by CI/CD (see Step 6) |
| No alert notification | Chrome: 🔒 icon → Notifications → Allow. Android: Settings → Apps → Chrome → Notifications on. Keep the app open (see *Arrival alerts*) |
| Alert fired late or not at all with the phone locked | Android paused the page. Install the app, turn on **Manter ecrã ligado**, or exclude Chrome from battery optimization |
| "Install app" not offered | The manifest uses an SVG icon; some Android versions want PNG icons. Add `icons/icon-192.png` and `icon-512.png` and list them in `manifest.webmanifest` |

---

## Tech Stack
- HTML5, CSS3, JavaScript (ES6+)
- Bootstrap 5 (CDN)
- Leaflet 1.9.4 (jsdelivr CDN, lazy-loaded) + OpenStreetMap tiles
- Service worker (`sw.js`, notifications only) + web app manifest
- MAVE API: https://mave.elevensystems.pt/api
- Hosting: GitHub Pages, deployed by GitHub Actions (`.github/workflows/ci-cd.yml`)
