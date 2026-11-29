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
