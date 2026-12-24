/**
 * MAVE Bus Tracking - Geolocation & distance helpers
 */

const Geo = {
    EARTH_RADIUS: 6371000, // meters
    WALK_SPEED: 80,        // meters per minute (~4.8 km/h)
    leafletPromise: null,  // Cached Leaflet loader

    /**
     * Get the current position once
     * @param {boolean} fresh - Skip the browser's cached position
     * @returns {Promise<{lat: number, lon: number, accuracy: number}>}
     */
    async getPosition(fresh = false) {
        if (!('geolocation' in navigator)) {
            throw new Error('O seu navegador não suporta geolocalização.');
        }

        try {
            // Try GPS first
            return await this.watchForPosition({
                enableHighAccuracy: true,
                maximumAge: fresh ? 0 : 60000
            }, this.platform() === 'android' ? 12000 : 8000); // CoreLocation (Mac/iOS) doesn't warm up like Android GPS
        } catch (error) {
            // Permission denied: retrying won't help
            if (error.code === 1) throw this.positionError(error);

            // GPS unavailable or too slow (common indoors on Android): fall back to Wi-Fi/network location
            try {
                return await this.watchForPosition({
                    enableHighAccuracy: false,
                    maximumAge: 300000
                }, 10000);
            } catch (fallbackError) {
                throw await this.diagnoseError(fallbackError);
            }
        }
    },

    /**
     * Wait for the first position from watchPosition.
     * Android Chrome often reports "unavailable" while the GPS warms up and delivers a fix
     * seconds later, so errors 2/3 are treated as temporary until waitMs runs out.
     * @param {object} options - PositionOptions (without timeout)
     * @param {number} waitMs - How long to keep listening
     * @returns {Promise<{lat: number, lon: number, accuracy: number}>}
     */
    watchForPosition(options, waitMs) {
        return new Promise((resolve, reject) => {
            let lastError = { code: 3 }; // Timeout if nothing at all arrives
            let watchId = null;

            const finish = (callback, value) => {
                clearTimeout(timer);
                if (watchId !== null) navigator.geolocation.clearWatch(watchId);
                callback(value);
            };

            const timer = setTimeout(() => finish(reject, lastError), waitMs);

            watchId = navigator.geolocation.watchPosition(
                (pos) => finish(resolve, {
                    lat: pos.coords.latitude,
                    lon: pos.coords.longitude,
                    accuracy: pos.coords.accuracy
                }),
                (error) => {
                    if (error.code === 1) {
                        finish(reject, error);
                    } else {
                        lastError = error; // Keep listening
                    }
                },
                options
            );
        });
    },

    /**
     * Final error message, checking whether the site itself has permission
     * @param {GeolocationPositionError} error
     * @returns {Promise<Error>}
     */
    async diagnoseError(error) {
        // Android only: the site is allowed, so the block is between Chrome and Android
        if (error.code === 2 && this.platform() === 'android' && await this.permissionState() === 'granted') {
            const err = new Error('O site tem permissão, mas o Chrome não está a receber a localização do Android. Abra Definições → Aplicações → Chrome → Autorizações → Localização → Permitir, e ative "Usar localização exata". Depois toque em Tentar novamente. Ou escolha a sua posição no mapa.');
            err.code = error.code;
            return err;
        }
        return this.positionError(error);
    },

    /**
     * Device family, for setting instructions
     * @returns {string} - 'android' | 'ios' | 'mac' | 'other'
     */
    platform() {
        const ua = navigator.userAgent;
        if (/Android/i.test(ua)) return 'android';
        if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
        if (/Macintosh/i.test(ua)) {
            return navigator.maxTouchPoints > 1 ? 'ios' : 'mac'; // iPad in desktop mode says "Macintosh"
        }
        return 'other';
    },

    /**
     * Turn a GeolocationPositionError into a user-facing message.
     * Code 2 on Mac/iOS is CoreLocation's kCLErrorLocationUnknown (often Wi-Fi off or Location Services off).
     * @param {GeolocationPositionError} error
     * @returns {Error}
     */
    positionError(error) {
        const byPlatform = {
            android: {
                1: 'Localização bloqueada para este site. No Chrome: toque em 🔒 junto ao endereço (ou ⋮ → Definições → Definições do site) → Localização → Permitir. Na app instalada: mantenha o ícone premido → Informações da app → Autorizações → Localização → Permitir.',
                2: 'Não foi possível determinar a sua localização. Verifique se a localização do telemóvel está ligada, se o Chrome tem permissão (Definições → Aplicações → Chrome → Autorizações → Localização) e se a "Precisão da localização Google" está ativa. Ou escolha a sua posição no mapa.',
                3: 'A obtenção da localização demorou demasiado. Verifique se a localização do telemóvel está ligada e tente novamente.'
            },
            ios: {
                1: 'Localização bloqueada para este site. Abra Definições → Safari (ou Chrome) → Localização → Permitir, e confirme em Definições → Privacidade e segurança → Serviços de localização que estão ligados.',
                2: 'O iPhone não conseguiu determinar a localização. Confirme em Definições → Privacidade e segurança → Serviços de localização que estão ligados e que o Safari/Chrome tem acesso ("Ao usar a app", com Localização exata). Ou escreva a morada em "Escolher no mapa".',
                3: 'A obtenção da localização demorou demasiado. Confirme que os Serviços de localização estão ligados e tente novamente, ou escreva a morada em "Escolher no mapa".'
            },
            mac: {
                1: 'Localização bloqueada para este site. Clique no 🔒 junto ao endereço → Localização → Permitir.',
                2: 'O Mac não conseguiu determinar a localização. Ligue o Wi-Fi (o Mac usa as redes Wi-Fi para se localizar) e confirme em Definições do Sistema → Privacidade e segurança → Serviços de localização que estão ativos para o Chrome/Safari. Ou escreva a morada em "Escolher no mapa".',
                3: 'A obtenção da localização demorou demasiado. Ligue o Wi-Fi e tente novamente, ou escreva a morada em "Escolher no mapa".'
            },
            other: {
                1: 'Localização bloqueada para este site. Clique no 🔒 junto ao endereço → Localização → Permitir.',
                2: 'Não foi possível determinar a sua localização. Confirme que a localização do dispositivo está ligada, ou escreva a morada em "Escolher no mapa".',
                3: 'A obtenção da localização demorou demasiado. Tente novamente, ou escreva a morada em "Escolher no mapa".'
            }
        };
        const messages = byPlatform[this.platform()];
        const err = new Error(messages[error.code] || 'Erro ao obter a localização.');
        err.code = error.code;
        return err;
    },

    /**
     * Find an address with Nominatim (OpenStreetMap). Usage policy: only on submit, max 1 request/second.
     * @param {string} query - Address typed by the user
     * @returns {Promise<Array<{name: string, lat: number, lon: number}>>}
     */
    async searchAddress(query) {
        const wait = this.lastAddressSearch + 1000 - Date.now();
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
        this.lastAddressSearch = Date.now();

        // Portuguese postal code ("4760-104", "4760104" or just "4760"): structured search
        const postal = query.trim().match(/^(\d{4})(?:-?(\d{3}))?$/);
        const where = postal
            ? { postalcode: postal[2] ? `${postal[1]}-${postal[2]}` : postal[1] }
            : { q: query };

        const params = new URLSearchParams({
            ...where,
            format: 'jsonv2',
            limit: '5',
            countrycodes: 'pt',
            'accept-language': 'pt-PT',
            addressdetails: '0',
            viewbox: '-8.75,41.60,-8.10,41.25', // Vale do Ave first, other places still allowed
            bounded: '0'
        });

        let results;
        try {
            const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            results = await response.json();
        } catch (error) {
            console.error('Error searching address:', error);
            throw new Error('Não foi possível procurar a morada.');
        }

        return results
            .map(r => ({ name: r.display_name, lat: parseFloat(r.lat), lon: parseFloat(r.lon) }))
            .filter(r => Number.isFinite(r.lat) && Number.isFinite(r.lon));
    },
    lastAddressSearch: 0,

    /**
     * Current geolocation permission for this site
     * @returns {Promise<string|null>} - 'granted' | 'prompt' | 'denied', or null if unknown
     */
    async permissionState() {
        try {
            const status = await navigator.permissions.query({ name: 'geolocation' });
            return status.state;
        } catch (error) {
            return null; // Permissions API unavailable
        }
    },

    /**
     * Distance between two points (equirectangular approximation, accurate at city scale)
     * @returns {number} - Distance in meters
     */
    distanceMeters(lat1, lon1, lat2, lon2) {
        const toRad = Math.PI / 180;
        const x = (lon2 - lon1) * toRad * Math.cos(((lat1 + lat2) / 2) * toRad);
        const y = (lat2 - lat1) * toRad;
        return Math.sqrt(x * x + y * y) * this.EARTH_RADIUS;
    },

    /**
     * Compass direction from one point to another (same approximation as distanceMeters)
     * @returns {number} - Degrees clockwise from north, 0-360
     */
    bearing(lat1, lon1, lat2, lon2) {
        const toRad = Math.PI / 180;
        const x = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * toRad);
        const y = lat2 - lat1;
        return (Math.atan2(x, y) / toRad + 360) % 360;
    },

    /**
     * Format a distance, e.g. "350 m" or "1,2 km"
     * @param {number} meters
     * @returns {string}
     */
    formatDistance(meters) {
        if (meters < 1000) {
            return `${Math.round(meters / 10) * 10} m`;
        }
        return `${(meters / 1000).toLocaleString('pt-PT', { maximumFractionDigits: 1 })} km`;
    },

    /**
     * Estimated walking time
     * @param {number} meters
     * @returns {number} - Minutes (at least 1)
     */
    walkMinutes(meters) {
        return Math.max(1, Math.round(meters / this.WALK_SPEED));
    },

    /**
     * Decode a Google encoded polyline (the API's journey.shape)
     * @param {string} encoded
     * @returns {Array<[number, number]>} - [[lat, lon], ...]
     */
    decodePolyline(encoded) {
        const points = [];
        let index = 0, lat = 0, lon = 0;

        // Each coordinate is a delta from the previous one, in 5-bit chunks offset by 63
        const nextValue = () => {
            let result = 0, shift = 0, byte;
            do {
                byte = encoded.charCodeAt(index++) - 63;
                result |= (byte & 0x1f) << shift;
                shift += 5;
            } while (byte >= 0x20 && index < encoded.length);
            return (result & 1) ? ~(result >> 1) : (result >> 1);
        };

        while (index < encoded.length) {
            lat += nextValue();
            lon += nextValue();
            points.push([lat / 1e5, lon / 1e5]);
        }
        return points;
    },

    pathLengthsCache: new WeakMap(), // points array -> metres from the start to each point

    pathLengths(points) {
        let lengths = this.pathLengthsCache.get(points);
        if (!lengths) {
            lengths = [0];
            for (let i = 1; i < points.length; i++) {
                const [a, b] = [points[i - 1], points[i]];
                lengths.push(lengths[i - 1] + this.distanceMeters(a[0], a[1], b[0], b[1]));
            }
            this.pathLengthsCache.set(points, lengths);
        }
        return lengths;
    },

    /**
     * Closest place on a path (decoded shape)
     * @param {Array<[number, number]>} points - At least 2
     * @param {number} from - Only look from this many metres along the path. It then takes the first
     *   pass near the point, as a route may use the same road twice.
     * @returns {{ lat: number, lon: number, at: number, off: number }} - at: metres along the path, off: metres away from it
     */
    snapToPath(points, lat, lon, from = null) {
        const lengths = this.pathLengths(points);
        const kx = Math.cos(lat * Math.PI / 180); // Degrees of longitude are shorter than of latitude
        let best = null;
        for (let i = 0; i < points.length - 1; i++) {
            if (from !== null) {
                if (lengths[i + 1] < from) continue;
                if (best && best.off < 60 && lengths[i] > best.at + 500) break;
            }
            const [a, b] = [points[i], points[i + 1]];
            const dx = (b[1] - a[1]) * kx;
            const dy = b[0] - a[0];
            const len2 = dx * dx + dy * dy;
            let f = len2 > 0 ? (((lon - a[1]) * kx) * dx + (lat - a[0]) * dy) / len2 : 0;
            f = Math.max(0, Math.min(1, f));
            const span = lengths[i + 1] - lengths[i];
            if (from !== null && span > 0) f = Math.max(f, Math.min(1, (from - lengths[i]) / span));
            const at = [a[0] + dy * f, a[1] + (b[1] - a[1]) * f];
            const off = this.distanceMeters(lat, lon, at[0], at[1]);
            if (!best || off < best.off) best = { lat: at[0], lon: at[1], at: lengths[i] + span * f, off };
        }
        return best;
    },

    /**
     * Place and direction of travel at a distance along a path
     * @param {number} at - Metres from the start
     * @returns {{ lat: number, lon: number, heading: number }}
     */
    pointOnPath(points, at) {
        const lengths = this.pathLengths(points);
        let i = 0;
        while (i < points.length - 2 && lengths[i + 1] <= at) i++;
        const [a, b] = [points[i], points[i + 1]];
        const span = lengths[i + 1] - lengths[i];
        const f = span > 0 ? Math.max(0, Math.min(1, (at - lengths[i]) / span)) : 0;
        return {
            lat: a[0] + (b[0] - a[0]) * f,
            lon: a[1] + (b[1] - a[1]) * f,
            heading: this.bearing(a[0], a[1], b[0], b[1])
        };
    },

    /**
     * Background tiles, the same on every map (softened in style.css, light in both themes)
     * @param {L.Map} map
     */
    addTiles(map) {
        return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        }).addTo(map);
    },

    /**
     * Lazy-load Leaflet (CSS + JS) once
     * @returns {Promise<object>} - The global L object
     */
    loadLeaflet() {
        if (window.L) return Promise.resolve(window.L);
        if (this.leafletPromise) return this.leafletPromise;

        const base = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/';

        // Wait for the CSS too: a map created before it applies gets a broken first layout
        const cssLoaded = new Promise((resolve) => {
            const css = document.createElement('link');
            css.rel = 'stylesheet';
            css.href = base + 'leaflet.css';
            css.onload = resolve;
            css.onerror = resolve; // The map still works (unstyled) without it
            document.head.appendChild(css);
        });

        const jsLoaded = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = base + 'leaflet.js';
            script.onload = resolve;
            script.onerror = () => {
                this.leafletPromise = null; // Allow a retry later
                script.remove();
                reject(new Error('Não foi possível carregar o mapa.'));
            };
            document.head.appendChild(script);
        });

        this.leafletPromise = Promise.all([cssLoaded, jsLoaded]).then(() => window.L);
        return this.leafletPromise;
    }
};

window.Geo = Geo;
