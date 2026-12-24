/**
 * MAVE Bus Tracking - Bus simulator for testing (dev site and localhost only).
 *
 * When on, MaveAPI.getLocations / getVehicleDetails add fake buses ("sim-<route>-<direction>")
 * to the real ones. Each fake bus runs a real trip of its line (real stops, timetable gaps
 * and shape) on a loop, so stop arrivals, the live maps and alerts all have data to show.
 * Production never simulates, even if the stored switch is on (localStorage is shared).
 */

const Simulator = {
    KEY: 'mave_simulate',
    SEED_LINES: 6,          // Lines given buses as soon as the Mapa tab asks for every bus
    LAYOVER_S: 120,         // Pause at the end of each trip before it starts again
    DELAYS_S: [0, 60, 180, -60],

    available: /\/dev\//.test(location.pathname) || ['localhost', '127.0.0.1'].includes(location.hostname),
    lines: new Map(),       // routeId -> Promise<Array<trip>> (one trip per direction)
    seeded: null,           // Promise of the first SEED_LINES lines
    stopIndex: null,        // Promise<Map<stopId, Array<route>>>, see stopRoutes

    active() {
        if (!this.available) return false;
        try {
            return localStorage.getItem(this.KEY) === '1';
        } catch (e) {
            return false;
        }
    },

    setEnabled(on) {
        try {
            if (on) localStorage.setItem(this.KEY, '1');
            else localStorage.removeItem(this.KEY);
        } catch (e) { /* Private mode: stays off */ }
        this.renderBadge();

        // Show the change now where live data is on screen; the rest catches up on its next refresh
        if (window.App && App.currentStop && typeof App.refreshStopData === 'function') App.refreshStopData();
        if (window.StopsMap && StopsMap.sheetStop) StopsMap.loadSheet();
        if (window.FavHome) {
            FavHome.live = new Map();
            FavHome.commute = null;
            FavHome.forceRefresh();
        }
        if (window.LiveMap) LiveMap.lookupAt = 0; // Find the lines of the new buses right away
    },

    init() {
        this.renderBadge();
    },

    renderBadge() {
        let badge = document.getElementById('simBadge');
        if (!this.active()) {
            if (badge) badge.remove();
            return;
        }
        if (badge) return;
        badge = document.createElement('div');
        badge.id = 'simBadge';
        badge.className = 'sim-badge';
        badge.setAttribute('role', 'status');
        badge.textContent = 'SIMULAÇÃO';
        badge.title = 'Autocarros simulados ligados (Definições → Programador)';
        document.body.appendChild(badge);
    },

    // ---------- API hooks (called by MaveAPI) ----------

    /**
     * Fake buses for /locations
     * @param {string|null} routeId - One line, or null for every bus (Mapa tab)
     */
    async locations(routeId) {
        let trips;
        if (routeId) {
            trips = await this.tripsOf(routeId);
        } else {
            if (!this.seeded) this.seeded = this.seed();
            await this.seeded;
            trips = (await Promise.all([...this.lines.values()])).flat();
        }
        return trips.map(trip => {
            const state = this.stateOf(trip);
            return {
                id: trip.id,
                position: state.position,
                delay: trip.delay,
                status: trip.delay === 0 ? 'ontime' : 'inTransit',
                color: trip.route.color
            };
        });
    },

    /**
     * Fake /locations/{id}
     */
    async details(vehicleId) {
        const [, routeId] = String(vehicleId).split('-');
        const trips = await this.tripsOf(routeId);
        const trip = trips.find(t => t.id === vehicleId);
        if (!trip) throw new Error('HTTP 404: bus not simulated');

        const state = this.stateOf(trip);
        return {
            id: trip.id,
            fleetId: 'SIM',
            licensePlate: 'SIMULADO',
            position: state.position,
            status: state.status,
            delay: trip.delay,
            currentStopSequence: state.currentStopSequence,
            route: trip.route,
            journey: {
                id: trip.journey.id,
                name: trip.journey.name,
                direction: trip.journey.direction,
                shape: trip.journey.shape || null,
                startTime: state.startTime,
                circulations: state.circulations
            }
        };
    },

    /**
     * Lines that serve a stop, for when the API lists none (no trips left today).
     * The first call reads the stops of every line; after that it's cached.
     */
    async stopRoutes(stopId) {
        if (!this.stopIndex) {
            this.stopIndex = this.buildStopIndex().catch(error => {
                console.error('Simulator: could not index the stops', error);
                this.stopIndex = null; // Try again next time
                return new Map();
            });
        }
        const routes = (await this.stopIndex).get(String(stopId)) || [];
        return routes.map(route => ({ ...route, journeys: [] }));
    },

    async buildStopIndex() {
        const routes = await MaveAPI.getRoutes();
        const index = new Map();
        let next = 0;
        const worker = async () => {
            while (next < routes.length) {
                const route = routes[next++];
                const stopIds = await MaveAPI.getRouteStops(route.id).catch(() => []);
                stopIds.forEach(id => {
                    const key = String(id);
                    if (!index.has(key)) index.set(key, []);
                    index.get(key).push(route);
                });
            }
        };
        await Promise.all(Array.from({ length: 6 }, worker));
        return index;
    },

    // ---------- Model ----------

    async seed() {
        try {
            const routes = await MaveAPI.getRoutes();
            await Promise.all(routes.slice(0, this.SEED_LINES).map(r => this.tripsOf(r.id)));
        } catch (error) {
            console.error('Simulator: could not seed lines', error);
        }
    },

    /**
     * The simulated trips of a line, built once from its real timetable
     */
    tripsOf(routeId) {
        const key = String(routeId);
        if (!this.lines.has(key)) {
            const promise = this.buildTrips(key).catch(error => {
                console.error(`Simulator: line ${key}`, error);
                this.lines.delete(key); // Try again next time
                return [];
            });
            this.lines.set(key, promise);
        }
        return this.lines.get(key);
    },

    async buildTrips(routeId) {
        const [route, journeys] = await Promise.all([
            MaveAPI.getRoute(routeId).catch(() => null),
            MaveAPI.getRouteJourneys(routeId)
        ]);
        const routeInfo = {
            id: String(routeId),
            name: route && route.name || '',
            nameShort: route && route.nameShort || String(routeId),
            color: route && route.color || '6c757d'
        };

        // One trip per direction
        const picked = [0, 1]
            .map(dir => (journeys || []).find(j => j.direction === dir))
            .filter(Boolean);

        const trips = await Promise.all(picked.map(async (journey) => {
            const details = await MaveAPI.getJourneyDetails(routeId, journey.id, true);
            const circs = (details.circulations || [])
                .filter(c => c.stage && c.stage.position)
                .sort((a, b) => a.sequence - b.sequence);
            const path = details.shape ? Geo.decodePolyline(details.shape) : [];
            return this.makeTrips(routeInfo, { ...journey, shape: details.shape }, circs, path);
        }));
        const real = trips.flat();
        return real.length > 0 ? real : this.tripsWithoutTimetable(routeInfo, route);
    },

    /**
     * Two buses of one trip, half a loop apart, so most stops have one on its way
     */
    makeTrips(routeInfo, journey, circs, path) {
        if (circs.length < 2) return [];
        const stopsAt = this.stopsAlong(circs, path);
        const offsets = this.offsetsOf(circs);
        const duration = offsets[offsets.length - 1];
        const cycle = duration + this.LAYOVER_S;
        const base = `sim-${routeInfo.id}-${journey.direction}`;
        const phase = (this.hash(base) % 997) / 997 * cycle; // Lines and directions don't run in step
        return [0, 1].map(n => {
            const id = `${base}-${n}`;
            return {
                id,
                route: routeInfo,
                journey,
                circs,
                path,
                stopsAt,
                offsets,
                duration,
                cycle,
                phase: phase + n * cycle / 2,
                delay: this.DELAYS_S[this.hash(id) % this.DELAYS_S.length]
            };
        });
    },

    /**
     * Metres along the path of each stop, so the bus follows the road between them
     * @returns {Array<number>|null} - null when the path doesn't fit the stops (straight lines instead)
     */
    stopsAlong(circs, path) {
        if (!path || path.length < 2) return null;
        const along = [];
        let from = 0;
        for (const c of circs) {
            const snap = Geo.snapToPath(path, c.stage.position.lat, c.stage.position.lon, from);
            if (!snap || snap.off > 300) return null;
            from = snap.at;
            along.push(from);
        }
        return along;
    },

    /**
     * No trips today: run the line's stops in the order they come along its path, there and back.
     * The API doesn't say which stops belong to each direction, so both serve all of them.
     */
    tripsWithoutTimetable(routeInfo, route) {
        const stages = (route && route.stops || []).map(s => s.stage).filter(s => s && s.position);
        const points = route && route.shape ? Geo.decodePolyline(route.shape) : [];
        const ordered = stages
            .map(stage => ({ stage, at: points.length > 1 ? Geo.snapToPath(points, stage.position.lat, stage.position.lon).at : 0 }))
            .sort((a, b) => a.at - b.at)
            .map(s => s.stage);

        return [0, 1].flatMap(direction => {
            const circs = (direction === 0 ? ordered : [...ordered].reverse())
                .map((stage, i) => ({ sequence: i + 1, stage }));
            const journey = { id: 'sim', name: routeInfo.name, direction, shape: direction === 0 ? route && route.shape : null };
            return this.makeTrips(routeInfo, journey, circs, direction === 0 ? points : [...points].reverse());
        });
    },

    /**
     * Seconds from the trip start to each stop (timetable gaps, or 1 min per stop if missing)
     */
    offsetsOf(circs) {
        const times = circs.map(c => (typeof c.departureTime === 'number' ? c.departureTime : c.arrivalTime));
        const valid = times.every((t, i) => typeof t === 'number' && (i === 0 || t >= times[i - 1]));
        const offsets = valid ? times.map(t => t - times[0]) : circs.map((c, i) => i * 60);
        // Too fast to watch (bad data): stretch to at least 40 s per stop
        const minDuration = (circs.length - 1) * 40;
        if (offsets[offsets.length - 1] < minDuration) return circs.map((c, i) => i * 60);
        return offsets;
    },

    /**
     * Where the bus is now and its upcoming stops
     */
    stateOf(trip) {
        const now = new Date();
        const nowSeconds = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
        const cycleT = (now.getTime() / 1000 + trip.phase) % trip.cycle;
        const t = Math.min(cycleT, trip.duration); // Layover: parked at the last stop

        let cur = 0;
        while (cur < trip.offsets.length - 1 && trip.offsets[cur + 1] <= t) cur++;

        const next = Math.min(cur + 1, trip.circs.length - 1);
        const span = trip.offsets[next] - trip.offsets[cur];
        const f = span > 0 ? (t - trip.offsets[cur]) / span : 0;
        let position;
        if (trip.stopsAt) {
            const { lat, lon } = Geo.pointOnPath(trip.path, trip.stopsAt[cur] + (trip.stopsAt[next] - trip.stopsAt[cur]) * f);
            position = { lat, lon };
        } else {
            const a = trip.circs[cur].stage.position;
            const b = trip.circs[next].stage.position;
            position = { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
        }

        const circulations = trip.circs.map((c, i) => {
            const secondsAway = trip.offsets[i] - t;
            const at = Math.round(nowSeconds + secondsAway);
            const circ = { sequence: c.sequence, stage: c.stage, departureTime: at, arrivalTime: at };
            if (i > cur) circ.dueInMinutes = Math.max(0, Math.round(secondsAway / 60));
            return circ;
        });

        return {
            position,
            status: cur >= trip.circs.length - 1 ? 'idleAt' : 'inTransit',
            currentStopSequence: trip.circs[cur].sequence,
            startTime: Math.round(nowSeconds - t),
            circulations
        };
    },

    hash(text) {
        let h = 0;
        for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
        return h;
    }
};

window.Simulator = Simulator;
document.addEventListener('DOMContentLoaded', () => Simulator.init());
