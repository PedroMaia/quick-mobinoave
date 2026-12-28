/**
 * MAVE Bus Tracking - Timetable of a day: trips of a line and trips from a stop,
 * cached and shared by the "Linhas" and "Horários" tabs, the planner and the stop page.
 * A day is 'YYYY-MM-DD', or '' for today.
 */

const Schedule = {
    CACHE_MS: 5 * 60 * 1000,  // Trip lists are re-read after 5 min
    DETAIL_CONCURRENCY: 6,    // Parallel /journeys/{id} requests

    lineCache: new Map(),     // routeId -> { at, data }
    stopCache: new Map(),     // "routeId:stopId" -> { at, data }
    detailCache: new Map(),   // "day:routeId:journeyId" -> Promise<details>
    pending: new Map(),       // cache key -> Promise
    failed: new Set(),        // cache keys whose last load failed

    /**
     * Seconds since midnight, local time
     */
    nowSeconds() {
        const now = new Date();
        return now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    },

    today() {
        return new Date().toDateString();
    },

    /**
     * Local calendar day some days from now, as the API wants it
     * @param {number} offset - 0 = today, 1 = tomorrow...
     * @returns {string} - 'YYYY-MM-DD'
     */
    dayISO(offset = 0) {
        const d = new Date();
        d.setDate(d.getDate() + offset);
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    },

    /**
     * "hoje", or "terça-feira, 29 de dezembro"
     * @param {string} day - 'YYYY-MM-DD' or ''
     */
    dayText(day) {
        if (!day) return 'hoje';
        return new Date(`${day}T12:00:00`).toLocaleDateString('pt-PT', { weekday: 'long', day: 'numeric', month: 'long' });
    },

    // ---------- Line trips ----------

    /** Cache key of a line's trips on a day */
    lineKey(routeId, day = '') {
        return day ? `${routeId}@${day}` : String(routeId);
    },

    /** Cached trips of a line, or null when not loaded */
    cachedJourneys(routeId, day = '') {
        return this.fresh(this.lineCache, this.lineKey(routeId, day));
    },

    /**
     * Trips of a line on a day, earliest first
     * @param {string} routeId
     * @param {boolean} force - Ignore the cache
     * @param {string} day - 'YYYY-MM-DD' or '' for today
     */
    journeys(routeId, force = false, day = '') {
        const id = String(routeId);
        return this.load(this.lineCache, this.lineKey(id, day), () => MaveAPI.getRouteJourneys(id, day), force);
    },

    // ---------- Direction of a line at a stop ----------

    SIDE_LOOKAHEAD_DAYS: 5,      // No trips today (Sunday, holiday): look at the next days
    sideTripsPromises: new Map(), // "today:routeId" -> Promise<[[{ direction, id }]]>, see sampleTrips

    /**
     * A few trips of the line to learn its stops from: first, middle and last of each direction,
     * in rounds (most stops are already found in the first one)
     */
    sampleTrips(routeId) {
        const key = `${this.today()}:${routeId}`;
        if (!this.sideTripsPromises.has(key)) {
            const promise = (async () => {
                let journeys = [];
                for (let i = 0; i <= this.SIDE_LOOKAHEAD_DAYS && journeys.length === 0; i++) {
                    journeys = await this.journeys(routeId, false, i === 0 ? '' : this.dayISO(i));
                }
                const byDirection = [0, 1].map(dir => journeys.filter(j => j.direction === dir));
                const seen = new Set();
                return [0, 0.5, 1].map(part => byDirection
                    .map(list => list[Math.round((list.length - 1) * part)])
                    .filter(j => j && !seen.has(j.id) && seen.add(j.id)));
            })();
            promise.catch(() => this.sideTripsPromises.delete(key)); // Try again next time
            this.sideTripsPromises.set(key, promise);
        }
        return this.sideTripsPromises.get(key);
    },

    /**
     * Which way a line goes at one side of the road, from its full trips. For stops whose own list
     * is empty: the API only lists there the trips still to come today.
     * @returns {Promise<{ direction: number, destination: string }|null>} - null when unknown or both ways
     */
    async directionAt(routeId, stopId) {
        for (const round of await this.sampleTrips(routeId)) {
            const trips = await Promise.all(round.map(j => this.details(routeId, j.id)));
            const found = new Map(); // direction -> destination
            trips.forEach((trip, i) => {
                const circs = trip.circulations || [];
                // The end of the line isn't a departure
                if (!circs.slice(0, -1).some(c => c.stage && String(c.stage.id) === String(stopId))) return;
                const last = circs[circs.length - 1].stage;
                found.set(round[i].direction, last && last.name ? App.titleCase(last.name) : '');
            });
            if (found.size > 1) return null;
            if (found.size === 1) {
                const [[direction, destination]] = found;
                return { direction, destination };
            }
        }
        return null;
    },

    // ---------- Trips from a stop ----------

    stopKey(routeId, stopId, day = '') {
        return day ? `${routeId}:${stopId}@${day}` : `${routeId}:${stopId}`;
    },

    /** Cached trips from a stop, or null when not loaded */
    cachedStopTrips(routeId, stopId, day = '') {
        return this.fresh(this.stopCache, this.stopKey(routeId, stopId, day));
    },

    /**
     * A line's trips of a day leaving a stop, with their arrival at the end of the line
     * @param {string} routeId
     * @param {string} stopId
     * @param {boolean} force - Ignore the cache
     * @param {string} day - 'YYYY-MM-DD' or '' for today
     * @returns {Promise<Array>} - [{ journeyId, direction, atStop, arrival, destination, isActive }], by atStop
     */
    stopTrips(routeId, stopId, force = false, day = '') {
        const key = this.stopKey(routeId, stopId, day);
        return this.load(this.stopCache, key, async () => {
            const journeys = await this.journeys(routeId, force, day);
            const details = await this.mapLimit(journeys, this.DETAIL_CONCURRENCY,
                j => this.details(routeId, j.id));

            const trips = [];
            details.forEach((trip, i) => {
                const circs = (trip && trip.circulations) || [];
                if (circs.length < 2) return;
                const last = circs[circs.length - 1];

                // A circular line can pass the same stop twice; the end of the line isn't a departure
                circs.slice(0, -1).forEach(c => {
                    if (!c.stage || String(c.stage.id) !== String(stopId) || typeof c.departureTime !== 'number') return;
                    trips.push({
                        journeyId: journeys[i].id,
                        direction: journeys[i].direction,
                        atStop: c.departureTime,
                        arrival: typeof last.arrivalTime === 'number' ? last.arrivalTime : null,
                        destination: last.stage && last.stage.name ? App.titleCase(last.stage.name) : '',
                        isActive: Boolean(journeys[i].isActive)
                    });
                });
            });

            return trips.sort((a, b) => a.atStop - b.atStop);
        }, force);
    },

    // ---------- Route on a map ----------

    pathCache: new Map(), // "path:routeId" -> { at, day, data }

    pathKey(routeId) {
        return `path:${routeId}`;
    },

    /** Cached paths of a line, or null when not loaded */
    cachedRoutePaths(routeId) {
        const entry = this.pathCache.get(this.pathKey(routeId));
        return entry && entry.day === this.today() ? entry.data : null;
    },

    /**
     * The line's path and ordered stops, one per direction (from the first trip of each
     * direction today). Without trips today: the line's overall shape and its stops, unordered.
     * @param {object} route - { id, name }
     * @param {boolean} force - Ignore the cache
     * @returns {Promise<Array>} - [{ direction, destination, shape, stops: [{ id, name, position }], unordered }]
     */
    routePaths(route, force = false) {
        const routeId = String(route.id);
        const key = this.pathKey(routeId);
        if (!force && this.cachedRoutePaths(routeId)) return Promise.resolve(this.cachedRoutePaths(routeId));

        return this.load(this.pathCache, key, async () => {
            const journeys = await this.journeys(routeId, force);

            const firstByDirection = new Map();
            journeys.forEach(j => {
                if (!firstByDirection.has(j.direction)) firstByDirection.set(j.direction, j);
            });

            const directions = [...firstByDirection.keys()].sort((a, b) => (a ?? 2) - (b ?? 2));
            const paths = (await Promise.all(directions.map(async dir => {
                const trip = await MaveAPI.getJourneyDetails(routeId, firstByDirection.get(dir).id, true);
                const stops = (trip.circulations || [])
                    .map(c => c.stage)
                    .filter(s => s && s.position && s.position.lat && s.position.lon)
                    .map(s => ({ id: String(s.id), name: App.titleCase(s.name || ''), position: s.position }));
                if (stops.length === 0) return null;
                const destination = App.destinationOf(route.name, dir) || stops[stops.length - 1].name;
                return { direction: dir, destination, shape: trip.shape || null, stops, unordered: false };
            }))).filter(Boolean);
            if (paths.length > 0) return paths;

            // No trips today: overall shape, stops of both directions
            const line = await MaveAPI.getRoute(routeId);
            const seen = new Set();
            const stops = (line.stops || [])
                .map(s => s.stage)
                .filter(s => s && s.position && s.position.lat && s.position.lon && !seen.has(s.id) && seen.add(s.id))
                .map(s => ({ id: String(s.id), name: App.titleCase(s.name || ''), position: s.position }))
                .sort((a, b) => a.name.localeCompare(b.name, 'pt'));
            return [{ direction: null, destination: '', shape: line.shape || null, stops, unordered: true }];
        }, force);
    },

    /**
     * One trip with times at every stop (doesn't change during the day)
     */
    details(routeId, journeyId) {
        const key = `${this.today()}:${routeId}:${journeyId}`;
        if (!this.detailCache.has(key)) {
            const promise = MaveAPI.getJourneyDetails(routeId, journeyId).catch(error => {
                this.detailCache.delete(key);
                throw error;
            });
            this.detailCache.set(key, promise);
        }
        return this.detailCache.get(key);
    },

    // ---------- Load state ----------

    isLoading(key) {
        return this.pending.has(key);
    },

    hasFailed(key) {
        return this.failed.has(key);
    },

    /**
     * Chip state of each trip: 'past', 'running', 'next' (first one still to leave) or ''
     * @param {Array<{start: number, end: number|null, isActive: boolean}>} trips - Earliest first
     * @returns {Array<string>}
     */
    states(trips) {
        const now = this.nowSeconds();
        let nextMarked = false;
        return trips.map(({ start, end, isActive }) => {
            const finish = typeof end === 'number' && end > start ? end : start;
            if (start <= now && (now < finish || isActive)) return 'running';
            if (finish < now) return 'past';
            if (!nextMarked) {
                nextMarked = true;
                return 'next';
            }
            return '';
        });
    },

    // ---------- Grouping (for groupsHTML) ----------

    /**
     * A line's trips of today, one group per direction
     * @param {object} route - { name } ("ORIGIN - DESTINATION VIA ...")
     * @param {Array} journeys - From journeys()
     */
    lineGroups(route, journeys) {
        const directions = [...new Set(journeys.map(j => j.direction))]
            .sort((a, b) => (a ?? 2) - (b ?? 2));

        return directions.map(dir => {
            const destination = App.destinationOf(route.name, dir);
            let heading = '';
            if (destination) heading = `→ ${destination}`;
            else if (directions.length > 1) heading = dir === 1 ? 'Sentido volta' : 'Sentido ida';

            const trips = journeys.filter(j => j.direction === dir).map(j => {
                const start = App.formatTime(j.startTime);
                const hasEnd = typeof j.endTime === 'number' && j.endTime > j.startTime;
                return {
                    start: j.startTime,
                    end: hasEnd ? j.endTime : null,
                    isActive: j.isActive,
                    text: start,
                    label: `Parte ${start}${hasEnd ? ` · chega ${App.formatTime(j.endTime)}` : ''}`
                };
            });
            return { heading, trips };
        });
    },

    /**
     * Trips leaving a stop ("09:47 → 10:00"), one group per destination in order of the first trip
     * @param {Array} trips - From stopTrips()
     */
    stopTripGroups(trips) {
        const groups = [];
        const byDestination = new Map();
        trips.forEach(trip => {
            const heading = trip.destination ? `→ ${trip.destination}` : '';
            if (!byDestination.has(heading)) {
                const group = { heading, trips: [] };
                byDestination.set(heading, group);
                groups.push(group);
            }

            const leaves = App.formatTime(trip.atStop);
            const arrives = trip.arrival !== null && trip.arrival >= trip.atStop ? App.formatTime(trip.arrival) : '';
            byDestination.get(heading).trips.push({
                start: trip.atStop,
                end: arrives ? trip.arrival : null,
                isActive: trip.isActive,
                text: arrives ? `${leaves} → ${arrives}` : leaves,
                label: `Sai desta paragem às ${leaves}` +
                    (arrives ? ` · chega${trip.destination ? ` a ${trip.destination}` : ''} às ${arrives}` : '')
            });
        });
        return groups;
    },

    // ---------- Panel HTML ----------

    STATE_LABELS: { running: ' · a decorrer', next: ' · próxima' },

    loadingHTML(text) {
        return `
            <div class="line-schedule text-muted small">
                <span class="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true"></span>${App.escapeHTML(text)}
            </div>
        `;
    },

    /**
     * @param {string} text - Error message
     * @param {string} retryAttrs - Attributes of the retry button (already escaped)
     */
    errorHTML(text, retryAttrs) {
        return `
            <div class="line-schedule">
                <p class="small text-danger mb-2">${App.escapeHTML(text)}</p>
                <button type="button" class="btn btn-sm btn-primary" ${retryAttrs}>Tentar novamente</button>
            </div>
        `;
    },

    emptyHTML(text) {
        return `<div class="line-schedule"><p class="small text-muted mb-0">${App.escapeHTML(text)}</p></div>`;
    },

    /**
     * Trips as time chips, one block per group
     * @param {Array<{heading: string, trips: Array<{start, end, isActive, text, label}>}>} groups
     *   trips earliest first; text/label are plain text
     * @param {string} note - Footer note
     * @param {string} day - 'YYYY-MM-DD' or '' for today; only today has past / running / next trips
     */
    groupsHTML(groups, note, day = '') {
        const blocks = groups.map(({ heading, trips }) => {
            const states = day ? trips.map(() => '') : this.states(trips);
            const chips = trips.map((trip, i) => {
                const label = trip.label + (this.STATE_LABELS[states[i]] || '');
                return `<span class="schedule-time ${states[i]}" title="${App.escapeHTML(label)}" aria-label="${App.escapeHTML(label)}">${App.escapeHTML(trip.text)}</span>`;
            }).join('');
            return `
                ${heading ? `<h6>${App.escapeHTML(heading)}</h6>` : ''}
                <div class="schedule-times">${chips}</div>
            `;
        }).join('');

        return `
            <div class="line-schedule">
                ${blocks}
                <p class="schedule-note">${App.escapeHTML(note)}</p>
            </div>
        `;
    },

    // ---------- Helpers ----------

    fresh(cache, key) {
        const entry = cache.get(key);
        return entry && Date.now() - entry.at < this.CACHE_MS && entry.day === this.today() ? entry.data : null;
    },

    async load(cache, key, loader, force) {
        if (!force) {
            const cached = this.fresh(cache, key);
            if (cached) return cached;
        }
        if (this.pending.has(key)) return this.pending.get(key);

        this.failed.delete(key);
        const promise = (async () => {
            try {
                const data = await loader();
                cache.set(key, { at: Date.now(), day: this.today(), data });
                return data;
            } catch (error) {
                this.failed.add(key);
                throw error;
            } finally {
                this.pending.delete(key);
            }
        })();
        this.pending.set(key, promise);
        return promise;
    },

    /**
     * Promise.all with at most `limit` calls running at once; failed items become null
     */
    async mapLimit(items, limit, fn) {
        const results = new Array(items.length).fill(null);
        let next = 0;
        let failures = 0;
        const worker = async () => {
            while (next < items.length) {
                const i = next++;
                try {
                    results[i] = await fn(items[i]);
                } catch (error) {
                    console.error('Error loading trip details:', error);
                    failures++;
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
        // Nothing came back at all: treat as a failure so the user can retry
        if (items.length > 0 && failures === items.length) throw new Error('Trip details unavailable');
        return results;
    }
};

window.Schedule = Schedule;
