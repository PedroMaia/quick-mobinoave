# MAVE Bus Tracking

Simple web application for real-time bus tracking in Vale do Ave region (northern Portugal).

## Features

- Search and select bus stops
- Filter by bus number to see all stops on that line (in route order)
- Real-time bus arrival countdowns
- Favorite stops (saved in localStorage, migrated from the old cookie), with an optional custom name and a set of lines to show (e.g. "Casa – linha 105")
- "Mapa" tab: every bus in the network on one map, labelled with its line, with line filter chips, updated every 20s. Save picked lines as a named view (one tap on Mapa or under Favoritos), and follow one bus: the map keeps it centred and shows its destination and next stop
- "Linhas" tab: searchable list of active lines, with shortcuts to the line's stops and its buses on the map
- "Definições" tab: default alert sound and minutes, nearby radius, manage favorites, clear all saved data
- Arrival alerts: 🔔 on a line at a stop warns you (notification, sound, vibration) when the next bus is 2–30 min away, once, while the app is open
- Live bus map: 🗺️ on a line shows its buses heading to the stop and the route, updated every 20s
- Installable app (PWA manifest with PNG icons + a service worker used only for notifications, no offline cache). On phones a banner offers to install it until it is installed: a one-tap "Instalar" on Android, Share → "Adicionar ao ecrã principal" steps on iOS. "Agora não" hides it for 14 days; Definições → Instalar app is always there
- "Perto de mim" tab: your location on a map plus all stops within an adjustable radius (200 m – 5 km, default 2 km), sorted by distance with walking time
- Mobile-friendly responsive design
- Portuguese interface

## Technology

- Pure HTML5, CSS3, JavaScript (ES6+)
- Bootstrap 5 (via CDN)
- Leaflet + OpenStreetMap tiles (lazy-loaded only when the "Perto de mim" tab is opened)
- Geolocation requires HTTPS (GitHub Pages) or `localhost`
- No build process required

## Local Development

Serve the app locally with Python:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000 in your browser.

## API

Uses the MAVE bus tracking API at `https://mave.elevensystems.pt/api`

**Note**: This is an unofficial reverse-engineered API. Endpoints and data formats may change without notice.

## License

MIT

## Credits

- MAVE (Mobilidade de Ave) for public transport services
- Eleven Systems for the tracking platform
