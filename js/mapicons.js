/**
 * MAVE Bus Tracking - Shared map icons: live bus pills, bus groups and bus-stop pins.
 * Uses window.L, so call these only after Geo.loadLeaflet().
 */

const MapIcons = {
    // Front of a bus: body in currentColor, windscreen and lights cut out
    BUS_GLYPH: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M7 2h10a3 3 0 0 1 3 3v12a2 2 0 0 1-1 1.73V20.5a1.5 1.5 0 0 1-1.5 1.5h-1a1.5 1.5 0 0 1-1.5-1.5V19H9v1.5A1.5 1.5 0 0 1 7.5 22h-1A1.5 1.5 0 0 1 5 20.5v-1.77A2 2 0 0 1 4 17V5a3 3 0 0 1 3-3zm-.5 4.5a1 1 0 0 0-1 1V11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V7.5a1 1 0 0 0-1-1h-11zM8 3.75a.75.75 0 0 0 0 1.5h8a.75.75 0 0 0 0-1.5H8zM7.5 14a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5zm9 0a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5z"/></svg>',

    STOP_SIZES: { sm: 22, md: 26, lg: 32 },
    PIN_RATIO: 1.207,       // Height of a stop pin (square + pointer) / its width

    MOVE_MS: 1500,          // Glide between two positions
    MOVE_MIN_M: 8,          // Below this the bus is standing (GPS jitter): no move, no turn
    MOVE_MAX_M: 2000,       // Above this it jumps (new trip, bad fix)

    /**
     * Live bus: pill with the line number above a dot at the exact position. Only the arrow turns.
     * Its state (moving / followed) is a class set by setState, so the icon isn't rebuilt
     * (open popups stay put).
     * @param {object} options - { label }
     */
    bus(options = {}) {
        return L.divIcon({
            className: '',
            html: `<div class="bus-pin">
                <span class="bus-pin-pill">${this.BUS_GLYPH}<span>${App.escapeHTML(String(options.label || '?'))}</span></span>
                <span class="bus-pin-dot"></span>
                <span class="bus-pin-arrow"></span>
            </div>`,
            iconSize: [0, 0],
            iconAnchor: [0, 0],
            popupAnchor: [0, -40]
        });
    },

    /**
     * Several buses too close to tell apart at this zoom
     * @param {number} count
     */
    busGroup(count) {
        return L.divIcon({
            className: '',
            html: `<div class="bus-group">${count}</div>`,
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
        const el = marker.getElement() && marker.getElement().querySelector('.bus-pin');
        if (!el) return;
        el.classList.toggle('is-moving', !!s.moving);
        el.classList.toggle('is-following', !!s.following);
    },

    /**
     * Turn a bus marker's arrow, the short way round (350° → 10° turns 20°, not 340°)
     * @param {L.Marker} marker
     * @param {number} [deg] - New heading; omitted: re-apply the current one (after setIcon)
     */
    setHeading(marker, deg) {
        if (typeof deg === 'number' && Number.isFinite(deg)) {
            const current = typeof marker.heading === 'number' ? marker.heading : deg;
            const delta = ((deg - current) % 360 + 540) % 360 - 180;
            marker.heading = current + delta;
        }
        const arrow = marker.getElement() && marker.getElement().querySelector('.bus-pin-arrow');
        if (arrow && typeof marker.heading === 'number') arrow.style.transform = `rotate(${marker.heading}deg)`;
    },

    ROAD_MAX_M: 40,         // GPS error corrected onto the route; further away the bus really is off it

    /**
     * A bus position moved onto its route when it's just GPS error
     * @param {Array<Array<number>>} path - Decoded shape, or null/undefined when unknown
     * @param {Array<number>} latLng - [lat, lon]
     */
    onRoad(path, latLng) {
        if (!path || path.length < 2) return latLng;
        const snap = Geo.snapToPath(path, latLng[0], latLng[1]);
        return snap.off <= this.ROAD_MAX_M ? [snap.lat, snap.lon] : latLng;
    },

    /**
     * Glide a bus marker to its new position, turning its arrow the way it went
     * @param {L.Marker} marker
     * @param {Array<number>} latLng - [lat, lon]
     * @param {Array<Array<number>>} [path] - Decoded shape of its trip: it then glides along the road
     * @returns {boolean} - true if it moved (false: standing, GPS jitter only)
     */
    moveMarker(marker, latLng, path) {
        const last = marker.targetLatLng || marker.getLatLng(); // Last known position, even mid-glide
        const to = L.latLng(this.onRoad(path, latLng));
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

        // Both ends on the path and a plausible way between them: follow its bends
        let along = null;
        if (path && path.length > 1) {
            const a = Geo.snapToPath(path, from.lat, from.lng);
            const b = Geo.snapToPath(path, to.lat, to.lng);
            const way = b.at - a.at;
            if (a.off <= this.ROAD_MAX_M && b.off <= this.ROAD_MAX_M && way > 0 && way < dist * 3 + 50) along = { start: a.at, way };
        }

        const start = performance.now();
        const step = (now) => {
            const p = Math.min(1, (now - start) / this.MOVE_MS);
            const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; // ease in-out
            if (along) {
                const at = Geo.pointOnPath(path, along.start + along.way * e);
                marker.setLatLng([at.lat, at.lon]);
                if (p === 1) this.setHeading(marker, at.heading);
            } else {
                marker.setLatLng([from.lat + (to.lat - from.lat) * e, from.lng + (to.lng - from.lng) * e]);
            }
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
     * Bus-stop pin, its tip on the stop
     * @param {object} options - { size: 'sm'|'md'|'lg', favorite: yellow pin }
     */
    stop(options = {}) {
        const px = this.STOP_SIZES[options.size] || this.STOP_SIZES.md;
        return L.divIcon({
            className: '',
            html: `<div class="stop-marker${options.favorite ? ' fav' : ''}">${this.BUS_GLYPH}</div>`,
            iconSize: [px, px],
            iconAnchor: [px / 2, px * this.PIN_RATIO],
            popupAnchor: [0, -px * this.PIN_RATIO]
        });
    },

    /**
     * Tooltip offset that clears a stop pin of the given size
     */
    tooltipOffset(size) {
        return [0, -((this.STOP_SIZES[size] || this.STOP_SIZES.md) * this.PIN_RATIO + 2)];
    }
};

window.MapIcons = MapIcons;
