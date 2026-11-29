/**
 * MAVE Bus Tracking - Today's timetable: trips of a line and trips from a stop,
 * cached and shared by the "Linhas" tab and the stop page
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

    // ---------- Line trips ----------

    /** Cached trips of a line, or null when not loaded */
    cachedJourneys(routeId) {
        return this.fresh(this.lineCache, String(routeId));
    },

    /**
     * Today's trips of a line, earliest first
     * @param {string} routeId
     * @param {boolean} force - Ignore the cache
     */
    journeys(routeId, force = false) {
        const id = String(routeId);
        return this.load(this.lineCache, id, () => MaveAPI.getRouteJourneys(id), force);
    },

    // ---------- Trips from a stop ----------

    stopKey(routeId, stopId) {
        return `${routeId}:${stopId}`;
    },

    /** Cached trips from a stop, or null when not loaded */
    cachedStopTrips(routeId, stopId) {
        return this.fresh(this.stopCache, this.stopKey(routeId, stopId));
    },

    /**
     * Today's trips of a line leaving a stop, with their arrival at the end of the line
     * @param {string} routeId
     * @param {string} stopId
     * @param {boolean} force - Ignore the cache
     * @returns {Promise<Array>} - [{ journeyId, direction, atStop, arrival, destination, isActive }], by atStop
     */
    stopTrips(routeId, stopId, force = false) {
        const key = this.stopKey(routeId, stopId);
        return this.load(this.stopCache, key, async () => {
            const journeys = await this.journeys(routeId, force);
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
     */
    groupsHTML(groups, note) {
        const blocks = groups.map(({ heading, trips }) => {
            const states = this.states(trips);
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
