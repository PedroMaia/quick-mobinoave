/**
 * MAVE Bus Tracking - Shared map icons: bus markers and bus-stop sign markers.
 * Uses window.L, so call these only after Geo.loadLeaflet().
 */

const MapIcons = {
    // Front of a bus: body in currentColor, windscreen and lights cut out
    BUS_GLYPH: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M7 2h10a3 3 0 0 1 3 3v12a2 2 0 0 1-1 1.73V20.5a1.5 1.5 0 0 1-1.5 1.5h-1a1.5 1.5 0 0 1-1.5-1.5V19H9v1.5A1.5 1.5 0 0 1 7.5 22h-1A1.5 1.5 0 0 1 5 20.5v-1.77A2 2 0 0 1 4 17V5a3 3 0 0 1 3-3zm-.5 4.5a1 1 0 0 0-1 1V11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V7.5a1 1 0 0 0-1-1h-11zM8 3.75a.75.75 0 0 0 0 1.5h8a.75.75 0 0 0 0-1.5H8zM7.5 14a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5zm9 0a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5z"/></svg>',

    STOP_SIZES: { sm: 22, md: 26, lg: 32 },

    MOVE_MS: 1500,          // Glide between two positions
    MOVE_MIN_M: 8,          // Below this the bus is standing (GPS jitter): no move, no turn
    MOVE_MAX_M: 2000,       // Above this it jumps (new trip, bad fix)

    /**
     * Only "#rgb"/"#rrggbb" colours reach the inline SVG
     */
    safeColor(color, fallback = '#6c757d') {
        const c = String(color || '').trim();
        const hex = c.startsWith('#') ? c : `#${c}`;
        return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex) ? hex : fallback;
    },

    // Bus bodies: one blue per line (cyan to navy), so lines differ but the map stays in one palette
    BUS_BLUES: ['#38bdf8', '#0ea5e9', '#0284c7', '#2563eb', '#1d4ed8', '#0891b2', '#0e7490', '#3b82f6'],
    BUS_NAVY: '#0b2540',     // Outline and glass
    BUS_DEFAULT: '#3b82f6',  // Line not known yet

    /**
     * The blue of a line's buses (always the same for one line)
     * @param {string|number} routeId
     */
    blueFor(routeId) {
        if (routeId === undefined || routeId === null || routeId === '') return this.BUS_DEFAULT;
        let h = 0;
        const text = String(routeId);
        for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
        return this.BUS_BLUES[h % this.BUS_BLUES.length];
    },

    /**
     * Mix a "#rrggbb" colour with white
     * @param {number} amount - 0 (same) to 1 (white)
     */
    lighten(hex, amount) {
        const n = parseInt(hex.slice(1), 16);
        const mix = c => Math.round(c + (255 - c) * amount).toString(16).padStart(2, '0');
        return `#${mix(n >> 16)}${mix((n >> 8) & 255)}${mix(n & 255)}`;
    },

    /**
     * Bus seen from above, front up: navy outline and glass, body in a blue with light from the front,
     * two white roof units (air conditioning), white rim so it stands out on any tile
     * @param {string} blue - "#rrggbb"
     */
    bus3dSVG(blue) {
        const navy = this.BUS_NAVY;
        const id = `bus3dBody${blue.slice(1)}`;
        return `<svg class="bus3d-svg" viewBox="0 0 26 46" aria-hidden="true">
            <defs>
                <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stop-color="${this.lighten(blue, 0.45)}"/>
                    <stop offset=".55" stop-color="${this.lighten(blue, 0.12)}"/>
                    <stop offset="1" stop-color="${blue}"/>
                </linearGradient>
            </defs>
            <rect x="0.7" y="7.4" width="3.4" height="2.4" rx="1.2" fill="${navy}"/>
            <rect x="21.9" y="7.4" width="3.4" height="2.4" rx="1.2" fill="${navy}"/>
            <rect x="3" y="2" width="20" height="42" rx="5.5" fill="none" stroke="#fff" stroke-width="3.6"/>
            <rect x="3" y="2" width="20" height="42" rx="5.5" fill="url(#${id})" stroke="${navy}" stroke-width="1.7"/>
            <rect x="4.2" y="6" width="2" height="34" rx="1" fill="${navy}" fill-opacity=".16"/>
            <rect x="19.8" y="6" width="2" height="34" rx="1" fill="${navy}" fill-opacity=".22"/>
            <path d="M5.9 5.7Q13 3.4 20.1 5.7L19.2 11.4Q13 10.2 6.8 11.4Z" fill="${navy}"/>
            <path d="M8.2 6.2Q11.2 5.3 14.4 5.2" fill="none" stroke="#fff" stroke-opacity=".7" stroke-width=".9" stroke-linecap="round"/>
            <rect x="7" y="13.6" width="12" height="25" rx="2.4" fill="#fff" fill-opacity=".14" stroke="${navy}" stroke-opacity=".35" stroke-width=".7"/>
            <rect x="9.6" y="16.8" width="6.8" height="6.8" rx="1.3" fill="#fff" stroke="${navy}" stroke-opacity=".25" stroke-width=".5"/>
            <rect x="9.6" y="28.6" width="6.8" height="6.8" rx="1.3" fill="#fff" stroke="${navy}" stroke-opacity=".25" stroke-width=".5"/>
            <rect x="6.9" y="39.9" width="12.2" height="2.3" rx="1.15" fill="${navy}"/>
        </svg>`;
    },

    /**
     * Speed lines behind the bus (shown while it moves)
     */
    bus3dTrailSVG(blue) {
        const id = `bus3dTrail${blue.slice(1)}`;
        return `<svg class="bus3d-trail" viewBox="0 0 26 24" aria-hidden="true">
            <defs>
                <linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="24">
                    <stop offset="0" stop-color="${this.lighten(blue, 0.15)}" stop-opacity=".95"/>
                    <stop offset="1" stop-color="${this.lighten(blue, 0.5)}" stop-opacity="0"/>
                </linearGradient>
            </defs>
            <g stroke="url(#${id})" stroke-linecap="round" fill="none">
                <path d="M7 1.5V15" stroke-width="2.4"/>
                <path d="M13 1.5V23" stroke-width="2.8"/>
                <path d="M19 1.5V18" stroke-width="2.4"/>
            </g>
        </svg>`;
    },

    /**
     * Live bus marker: top-down bus that turns to its heading. Its state (moving / stopped / followed)
     * is a class set by setState, so it changes without rebuilding the icon (open popups stay put).
     * @param {object} options - { routeId, label, lineColor (official, for the label), textColor }
     */
    bus3d(options = {}) {
        const blue = this.blueFor(options.routeId);
        const lineColor = this.safeColor(options.lineColor, blue);
        const label = options.label
            ? `<span class="bus3d-label" style="background-color: ${lineColor}; color: ${this.safeColor(options.textColor, '#fff')}">${App.escapeHTML(String(options.label))}</span>`
            : '';
        return L.divIcon({
            className: '',
            html: `<div class="bus3d is-stopped" style="--bus-blue: ${blue}">
                <span class="bus3d-halo" aria-hidden="true"></span>
                <div class="bus3d-body">${this.bus3dTrailSVG(blue)}${this.bus3dSVG(blue)}</div>
                ${label}
            </div>`,
            iconSize: [44, 44],
            iconAnchor: [22, 22]
        });
    },

    /**
     * Show a bus as moving, stopped or followed
     * @param {L.Marker} marker
     * @param {object} [state] - { moving, following }; omitted: re-apply the last one (after setIcon)
     */
    setState(marker, state) {
        if (state) marker.busState = { ...(marker.busState || {}), ...state };
        const s = marker.busState || {};
        const el = marker.getElement() && marker.getElement().querySelector('.bus3d');
        if (!el) return;
        el.classList.toggle('is-moving', !!s.moving);
        el.classList.toggle('is-stopped', !s.moving);
        el.classList.toggle('is-following', !!s.following);
    },

    /**
     * Turn a bus marker, the short way round (350° → 10° turns 20°, not 340°)
     * @param {L.Marker} marker
     * @param {number} [deg] - New heading; omitted: re-apply the current one (after setIcon)
     */
    setHeading(marker, deg) {
        if (typeof deg === 'number' && Number.isFinite(deg)) {
            const current = typeof marker.heading === 'number' ? marker.heading : deg;
            const delta = ((deg - current) % 360 + 540) % 360 - 180;
            marker.heading = current + delta;
        }
        const body = marker.getElement() && marker.getElement().querySelector('.bus3d-body');
        if (body && typeof marker.heading === 'number') body.style.transform = `rotate(${marker.heading}deg)`;
    },

    /**
     * Glide a bus marker to its new position, turning it the way it went
     * @param {L.Marker} marker
     * @param {Array<number>} latLng - [lat, lon]
     * @returns {boolean} - true if it moved (false: standing, GPS jitter only)
     */
    moveMarker(marker, latLng) {
        const last = marker.targetLatLng || marker.getLatLng(); // Last known position, even mid-glide
        const to = L.latLng(latLng);
        const dist = Geo.distanceMeters(last.lat, last.lng, to.lat, to.lng);
        if (dist < this.MOVE_MIN_M) return false;

        const from = marker.getLatLng();
        marker.targetLatLng = to; // Where it is going (e.g. to pan a followed bus there)
        this.setHeading(marker, Geo.bearing(last.lat, last.lng, to.lat, to.lng));
        if (marker.moveFrame) cancelAnimationFrame(marker.moveFrame);
        marker.moveFrame = null;

        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (dist > this.MOVE_MAX_M || reduce || document.hidden || !marker.getElement()) {
            marker.setLatLng(to);
            return true;
        }

        const start = performance.now();
        const step = (now) => {
            const p = Math.min(1, (now - start) / this.MOVE_MS);
            const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; // ease in-out
            marker.setLatLng([from.lat + (to.lat - from.lat) * e, from.lng + (to.lng - from.lng) * e]);
            marker.moveFrame = p < 1 ? requestAnimationFrame(step) : null;
        };
        marker.moveFrame = requestAnimationFrame(step);
        return true;
    },

    /**
     * Heading of the route shape where the bus is (nearest segment), for buses that haven't moved yet
     * @param {Array<Array<number>>} points - Decoded shape [[lat, lon], ...]
     * @param {Array<number>} latLng - [lat, lon]
     * @returns {number|null}
     */
    headingOnShape(points, latLng) {
        if (!points || points.length < 2) return null;
        const [lat, lon] = latLng;
        let best = Infinity;
        let heading = null;
        for (let i = 0; i < points.length - 1; i++) {
            const a = points[i];
            const b = points[i + 1];
            if (a[0] === b[0] && a[1] === b[1]) continue;
            // Distance to the segment's midpoint and ends: good enough at street scale
            const d = Math.min(
                Geo.distanceMeters(lat, lon, a[0], a[1]),
                Geo.distanceMeters(lat, lon, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
            );
            if (d < best) {
                best = d;
                heading = Geo.bearing(a[0], a[1], b[0], b[1]);
            }
        }
        return heading;
    },

    /**
     * Bus-stop sign: rounded square with a bus, centred on the stop
     * @param {object} options - { color, size: 'sm'|'md'|'lg', favorite: yellow sign }
     */
    stop(options = {}) {
        const px = this.STOP_SIZES[options.size] || this.STOP_SIZES.md;
        const cls = `stop-marker stop-marker-${options.size || 'md'}${options.favorite ? ' fav' : ''}`;
        const style = options.favorite ? '' : ` style="background-color: ${options.color || '#198754'}"`;
        return L.divIcon({
            className: '',
            html: `<div class="${cls}"${style}>${this.BUS_GLYPH}</div>`,
            iconSize: [px, px],
            iconAnchor: [px / 2, px / 2]
        });
    },

    /**
     * Tooltip offset that clears a stop sign of the given size
     */
    tooltipOffset(size) {
        return [0, -((this.STOP_SIZES[size] || this.STOP_SIZES.md) / 2 + 2)];
    }
};

window.MapIcons = MapIcons;
