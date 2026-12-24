/**
 * MAVE Bus Tracking - Favorites section above the Paragens map:
 * "Percurso diário" (home → work stop picked by the time of day, live arrivals) and
 * "Acesso rápido" (grid of favorite stops with their next scheduled departures + pinned lines)
 */

const FavHome = {
    ROUTES_TTL_MS: 10 * 60 * 1000, // Lines + timetable of a stop barely change: reload every 10 min
    COMMUTE_REFRESH_MS: 30000,     // Live arrivals of the daily trip stop
    LINES_REFRESH_MS: 60000,       // Buses running on the pinned lines
    TICK_MS: 30000,                // Recompute the next departures (no request)
    AFTERNOON_HOUR: 14,            // From this hour the "volta" stop is shown
    MAX_TIMES: 3,

    initialized: false,
    visible: false,
    timer: null,
    routesCache: new Map(),   // stop group ID -> { at, routes, failed, loading }
    commute: null,            // { stopId, routes, at, failed, loading } live data of the daily trip stop
    commuteRequest: 0,
    lineCounts: new Map(),    // routeId -> buses running (null = unknown)
    linesAt: 0,
    linesLoading: false,
    swapped: false,           // "Ver ida/volta" pressed: show the other leg
    dataAt: 0,                // Last successful load ("Atualizado há")
    ageTimer: null,
    LIVE_REFRESH_MS: 25000,   // Just under TICK_MS, so every tick reloads the live times
    live: new Map(),          // "stopId:routeId" -> live arrivals of the favorite stops
    liveAt: 0,
    liveRequest: 0,           // Guards against slow answers after "Atualizar" or the simulator switch

    show() {
        this.visible = true;
        if (!this.initialized) this.init();
        this.render();
        this.refreshData();
        this.start();
    },

    hide() {
        this.visible = false;
        this.stop();
    },

    init() {
        this.initialized = true;
        document.getElementById('favHome').addEventListener('click', (e) => this.onClick(e));

        // Timers are throttled in the background: pause and catch up when back
        document.addEventListener('visibilitychange', () => {
            if (!this.visible) return;
            if (document.hidden) {
                this.stop();
            } else {
                this.render();
                this.refreshData();
                this.start();
            }
        });
    },

    start() {
        this.stop();
        this.timer = setInterval(() => {
            this.render();      // Departures move on with the clock
            this.refreshData(); // Only what went stale is fetched
        }, this.TICK_MS);
        this.ageTimer = setInterval(() => this.renderAge(), 1000);
    },

    stop() {
        clearInterval(this.timer);
        clearInterval(this.ageTimer);
        this.timer = null;
        this.ageTimer = null;
    },

    /**
     * "Atualizar": everything counts as stale, so refreshData loads it again
     */
    forceRefresh() {
        this.routesCache.forEach(entry => { entry.at = 0; });
        if (this.commute) this.commute.at = 0;
        this.linesAt = 0;
        this.liveAt = 0;
        this.liveRequest++;
        this.refreshData();
    },

    renderAge() {
        const el = document.querySelector('#favHome [data-fav-age]');
        if (el) el.textContent = this.dataAt ? `Atualizado há ${App.ageText(this.dataAt)}` : 'A carregar...';
    },

    /**
     * Stops loaded or filter changed (from StopsMap.render): draw again and load what's missing
     */
    update() {
        this.render();
        if (this.visible) this.refreshData();
    },

    // ---------- Data ----------

    /**
     * Fetch whatever is missing or stale, then redraw
     */
    refreshData() {
        if (!this.visible || document.hidden) return;

        Storage.getFavorites().forEach(fav => {
            const group = App.groupByStopId.get(fav.id);
            if (group) this.loadRoutes(group);
        });

        const leg = this.commuteLeg();
        if (leg) this.loadCommute(leg.fav);

        this.loadLineCounts();
        this.loadLive();
    },

    /**
     * Live arrivals at the favorite stops. Each line is asked once, for all the stops it serves.
     */
    async loadLive() {
        // Stops may still be loading: update() calls again once they're there
        const favorites = Storage.getFavorites().filter(fav => App.groupByStopId.get(fav.id));
        if (favorites.length === 0 || Date.now() - this.liveAt < this.LIVE_REFRESH_MS) return;
        this.liveAt = Date.now();
        const request = ++this.liveRequest;

        const byLine = new Map(); // routeId -> Set of stop IDs
        await Promise.all(favorites.map(async (fav) => {
            const entry = await this.loadRoutes(App.groupByStopId.get(fav.id));
            this.favoriteRoutes(fav, entry.routes).forEach(route => {
                const id = String(route.id);
                if (!byLine.has(id)) byLine.set(id, new Set());
                byLine.get(id).add(String(route.stop.id));
            });
        }));

        const live = new Map();
        await Promise.all([...byLine].map(async ([routeId, stopIds]) => {
            try {
                const result = await MaveAPI.getArrivalsAtStops(routeId, [...stopIds]);
                result.forEach(({ arrivals }, stopId) => live.set(`${stopId}:${routeId}`, arrivals));
            } catch (error) {
                console.error(`Error loading live buses of line ${routeId}:`, error); // The card shows its timetable
            }
        }));
        if (request !== this.liveRequest) return;
        this.live = live;
        if (live.size > 0) this.dataAt = Date.now();
        this.render();
        this.renderAge();
    },

    /**
     * Live buses on their way to a stop, soonest first (each bus once, even if it serves both sides)
     * @returns {Array} - [{ route, arrival }]
     */
    liveArrivals(routes) {
        const seen = new Set();
        return routes
            .flatMap(route => (this.live.get(`${route.stop.id}:${route.id}`) || []).map(arrival => ({ route, arrival })))
            .sort((a, b) => a.arrival.dueInMinutes - b.arrival.dueInMinutes)
            .filter(({ arrival }) => !seen.has(arrival.vehicleId) && seen.add(arrival.vehicleId));
    },

    /**
     * Lines + today's timetable of a favorite stop (cached)
     * @returns {Promise<object>} - Cache entry { at, routes, failed }
     */
    loadRoutes(group) {
        const cached = this.routesCache.get(group.id);
        if (cached && (cached.promise || Date.now() - cached.at < this.ROUTES_TTL_MS)) {
            return cached.promise || Promise.resolve(cached);
        }

        const entry = { at: Date.now(), routes: cached ? cached.routes : null, failed: false, promise: null };
        this.routesCache.set(group.id, entry);
        entry.promise = (async () => {
            try {
                entry.routes = await App.loadGroupRoutes(group);
                entry.failed = false;
                this.dataAt = Date.now();
            } catch (error) {
                console.error(`Error loading lines of favorite ${group.id}:`, error);
                entry.failed = !entry.routes;
                entry.at = Date.now() - this.ROUTES_TTL_MS + 60000; // Try again in a minute
            }
            entry.promise = null;
            this.render();
            return entry;
        })();
        return entry.promise;
    },

    async loadCommute(fav) {
        const group = App.groupByStopId.get(fav.id);
        if (!group) return;

        const current = this.commute && this.commute.stopId === group.id ? this.commute : null;
        if (current && (current.loading || Date.now() - current.at < this.COMMUTE_REFRESH_MS)) return;

        const request = ++this.commuteRequest;
        const entry = { stopId: group.id, routes: current ? current.routes : null, at: Date.now(), failed: false, loading: true };
        this.commute = entry;

        try {
            const base = await this.loadRoutes(group);
            if (!base.routes) throw new Error('No lines');
            // Copies: live data must not stick to the cached timetable
            const routes = await App.enrichRoutesWithLiveData(base.routes.map(r => ({ ...r })));
            if (request !== this.commuteRequest) return;
            entry.routes = routes;
            this.dataAt = Date.now();
        } catch (error) {
            if (request !== this.commuteRequest) return;
            console.error('Error loading daily trip arrivals:', error);
            entry.failed = !entry.routes;
        }
        entry.at = Date.now();
        entry.loading = false;
        this.render();
    },

    async loadLineCounts() {
        const ids = Storage.getPinnedLines();
        if (ids.length === 0 || this.linesLoading || Date.now() - this.linesAt < this.LINES_REFRESH_MS) return;

        this.linesLoading = true;
        await Promise.all(ids.map(async (id) => {
            try {
                const vehicles = await MaveAPI.getLocations(id);
                const running = (Array.isArray(vehicles) ? vehicles : [])
                    .filter(v => v.position && v.position.lat && v.position.lon);
                this.lineCounts.set(id, running.length);
                this.dataAt = Date.now();
            } catch (error) {
                console.error(`Error loading buses of line ${id}:`, error);
                this.lineCounts.set(id, null);
            }
        }));
        this.linesAt = Date.now();
        this.linesLoading = false;
        this.render();
    },

    // ---------- Helpers ----------

    /**
     * Favorite to show as the daily trip: "ida" in the morning, "volta" in the afternoon
     * @returns {object|null} - { fav, leg: 'out'|'back', other: favorite of the other leg or null }
     */
    commuteLeg() {
        const favorites = Storage.getFavorites();
        const byLeg = {
            out: favorites.find(f => f.commute === 'out'),
            back: favorites.find(f => f.commute === 'back')
        };
        if (!byLeg.out && !byLeg.back) return null;

        let leg = new Date().getHours() < this.AFTERNOON_HOUR ? 'out' : 'back';
        if (this.swapped) leg = leg === 'out' ? 'back' : 'out';
        if (!byLeg[leg]) leg = leg === 'out' ? 'back' : 'out';

        const otherLeg = leg === 'out' ? 'back' : 'out';
        return { fav: byLeg[leg], leg, other: byLeg[otherLeg] || null };
    },

    /**
     * Lines of a favorite (only the ones it was limited to, unless none still serve the stop)
     */
    favoriteRoutes(fav, routes) {
        if (!routes || !fav.routeIds || fav.routeIds.length === 0) return routes || [];
        const wanted = new Set(fav.routeIds.map(String));
        const matching = routes.filter(r => wanted.has(String(r.id)));
        return matching.length > 0 ? matching : routes;
    },

    nowSeconds() {
        const now = new Date();
        return now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    },

    /**
     * Next scheduled departures of all the stop's lines together
     * @returns {Array} - [{ route, time: 'HH:MM' }]
     */
    nextDepartures(routes, count) {
        const now = this.nowSeconds();
        const seen = new Set();
        const all = [];
        routes.forEach(route => {
            (route.journeys || []).forEach(j => {
                if (!(j.startTime > now)) return;
                const key = `${route.id}:${j.startTime}`; // Same line on both road sides at the same time
                if (seen.has(key)) return;
                seen.add(key);
                all.push({ route, startTime: j.startTime });
            });
        });
        return all
            .sort((a, b) => a.startTime - b.startTime)
            .slice(0, count)
            .map(d => ({ route: d.route, time: App.formatTime(d.startTime) }));
    },

    uniqueLines(routes) {
        const byId = new Map();
        routes.forEach(r => { if (!byId.has(String(r.id))) byId.set(String(r.id), r); });
        return [...byId.values()].sort((a, b) => (parseInt(a.nameShort) || 0) - (parseInt(b.nameShort) || 0));
    },

    sign(route, extraClass = '') {
        return `<span class="line-sign fav-sign ${extraClass}" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>`;
    },

    // ---------- Render ----------

    render() {
        const box = document.getElementById('favHome');
        if (!box) return;
        const html = this.buildHTML();
        // Data arrives in bits: skip identical redraws so a tap in progress isn't lost
        if (html !== this.lastHTML) {
            box.innerHTML = html;
            this.lastHTML = html;
            this.renderAge();
        }
    },

    lastHTML: null,

    buildHTML() {
        const favorites = Storage.getFavorites();
        const pinned = Storage.getPinnedLines();

        if (favorites.length === 0 && pinned.length === 0) {
            return `
                <button type="button" class="fav-card-empty" data-fav-add>
                    <span class="fav-plus" aria-hidden="true">+</span> Fixe uma linha ou paragem favorita
                </button>
            `;
        }

        // The daily trip has its own card
        const leg = this.commuteLeg();
        const gridFavorites = favorites.filter(f => !leg || f.id !== leg.fav.id);

        const stopCards = gridFavorites.map(fav => this.stopCardHTML(fav)).join('');
        const lineCards = pinned.map(id => this.lineCardHTML(id)).join('');

        return `
            <div class="status-card mb-2">
                <span class="status-card-icon">${MapIcons.BUS_GLYPH}</span>
                <span class="status-card-main"><strong>${favorites.length}</strong> ${favorites.length === 1 ? 'paragem favorita' : 'paragens favoritas'}</span>
                <span class="status-card-age" data-fav-age></span>
                <button type="button" class="status-card-btn" data-fav-refresh>Atualizar</button>
            </div>
            <button type="button" class="fav-search mb-2" data-fav-search>
                <svg class="stops-search-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
                <span>Paragem, linha ou morada</span>
            </button>
            ${leg ? this.commuteHTML(leg) : ''}
            <div class="fav-block-head">
                <h2 class="fav-block-title">Acesso rápido</h2>
                <button type="button" class="fav-link" data-fav-manage>Gerir</button>
            </div>
            <div class="fav-grid">
                ${stopCards}${lineCards}
                <button type="button" class="fav-card fav-card-add" data-fav-add aria-label="Adicionar favorita">
                    <span class="fav-plus" aria-hidden="true">+</span><span>Adicionar</span>
                </button>
            </div>
        `;
    },

    /**
     * Marks a live time: tapping it opens the stop with that line's live map (see onClick).
     * A shortcut inside the card's button; with a keyboard, the stop page has the same map button.
     */
    liveAttr(route) {
        return ` data-fav-live="${App.escapeHTML(route.key)}" title="Ver em directo"`;
    },

    /**
     * Name of a favorite: the user's own as typed, the API's "BAJOUCAS (LEMENHE)" as "Bajoucas (Lemenhe)"
     */
    labelOf(fav) {
        const label = Storage.favoriteLabel(fav);
        return label === fav.name ? App.titleCase(label) : label;
    },

    commuteHTML(leg) {
        const fav = leg.fav;
        const group = App.groupByStopId.get(fav.id);
        const label = this.labelOf(fav);
        const legText = leg.leg === 'out' ? 'Ida' : 'Volta';
        const otherText = leg.leg === 'out' ? 'Ver volta' : 'Ver ida';

        let body;
        const data = this.commute && group && this.commute.stopId === group.id ? this.commute : null;
        // Inside a <button>: phrasing content only (spans)
        if (!group) {
            body = '<span class="fav-muted">Paragem indisponível.</span>';
        } else if (!data || !data.routes) {
            body = data && data.failed
                ? '<span class="fav-muted">Não foi possível carregar as chegadas.</span>'
                : '<span class="fav-muted"><span class="spinner-border spinner-border-sm" aria-hidden="true"></span> A carregar chegadas...</span>';
        } else {
            const routes = this.favoriteRoutes(fav, data.routes);
            const rows = [...routes]
                .sort((a, b) => StopsMap.nextMinutes(a) - StopsMap.nextMinutes(b))
                .filter(r => StopsMap.nextMinutes(r) !== Infinity)
                .slice(0, this.MAX_TIMES);
            body = rows.length === 0
                ? '<span class="fav-muted">Sem mais partidas hoje.</span>'
                : rows.map(route => this.commuteRowHTML(route)).join('');
        }

        return `
            <div class="fav-block-head">
                <h2 class="fav-block-title">Percurso diário</h2>
                <span class="fav-leg">${legText}</span>
                ${leg.other ? `<button type="button" class="fav-link" data-fav-swap>${otherText}</button>` : ''}
            </div>
            <button type="button" class="fav-commute" data-fav-stop="${App.escapeHTML(String(fav.id))}">
                <span class="fav-card-head">
                    <span class="fav-star" aria-hidden="true">★</span>
                    <span class="fav-card-name">${App.escapeHTML(label)}</span>
                    <span class="fav-chev" aria-hidden="true">›</span>
                </span>
                <span class="fav-commute-rows">${body}</span>
            </button>
        `;
    },

    commuteRowHTML(route) {
        const destination = App.destinationOf(route.name, route.direction) || App.titleCase(route.name);
        const live = route.liveData || [];
        let times;
        if (live.length > 0) {
            times = live.slice(0, 2).map(a => App.liveTimeHTML(a, 'fav-time')).join('');
        } else {
            times = App.getNextJourneys(route.journeys, 2).map(t => `<span class="fav-time">${t}</span>`).join('');
        }
        return `
            <span class="fav-commute-row"${live.length > 0 ? this.liveAttr(route) : ''}>
                ${this.sign(route)}
                <span class="fav-dest">→ ${App.escapeHTML(destination)}</span>
                <span class="fav-times">${times}</span>
            </span>
        `;
    },

    stopCardHTML(fav) {
        const group = App.groupByStopId.get(fav.id);
        const cached = group && this.routesCache.get(group.id);
        const label = this.labelOf(fav);

        let lines = '';
        let times;
        if (!group) {
            times = '<span class="fav-muted">Paragem indisponível</span>';
        } else if (!cached || !cached.routes) {
            times = cached && cached.failed
                ? '<span class="fav-muted">Sem dados</span>'
                : '<span class="fav-muted">A carregar...</span>';
        } else {
            const routes = this.favoriteRoutes(fav, cached.routes);
            // Live buses first; the timetable fills the rest with lines that have no bus on its way
            const live = this.liveArrivals(routes).slice(0, this.MAX_TIMES);
            const liveLines = new Set(live.map(l => String(l.route.id)));
            const scheduled = this.nextDepartures(routes.filter(r => !liveLines.has(String(r.id))), this.MAX_TIMES - live.length);
            const next = [
                ...live.map(l => ({ route: l.route, live: true, html: App.liveTimeHTML(l.arrival, 'fav-time') })),
                ...scheduled.map(d => ({ route: d.route, html: `<span class="fav-time">${d.time}</span>` }))
            ];
            times = next.length === 0
                ? '<span class="fav-muted">Sem mais partidas hoje</span>'
                : next.map(d => `<span class="fav-dep"${d.live ? this.liveAttr(d.route) : ''}>${this.sign(d.route)}${d.html}</span>`).join('');
            // The other lines of the stop, small: the ones above already show their number
            const shown = new Set(next.map(d => String(d.route.id)));
            lines = this.uniqueLines(routes)
                .filter(r => !shown.has(String(r.id)))
                .map(r => this.sign(r, 'fav-sign-xs'))
                .join('');
        }

        return `
            <button type="button" class="fav-card fav-card-stop" data-fav-stop="${App.escapeHTML(String(fav.id))}">
                <span class="fav-card-head">
                    <span class="fav-star" aria-hidden="true">★</span>
                    <span class="fav-card-name">${App.escapeHTML(label)}</span>
                    <span class="fav-chev" aria-hidden="true">›</span>
                </span>
                <span class="fav-card-times">${times}</span>
                ${lines ? `<span class="fav-card-lines"><span class="fav-muted">Também param aqui</span>${lines}</span>` : ''}
            </button>
        `;
    },

    lineCardHTML(routeId) {
        const route = App.routes.find(r => String(r.id) === String(routeId));
        if (!route) {
            return `
                <div class="fav-card fav-card-line fav-card-missing">
                    <span class="fav-muted">Linha indisponível</span>
                    <button type="button" class="fav-link" data-fav-unpin="${App.escapeHTML(String(routeId))}">Remover</button>
                </div>
            `;
        }

        const from = App.destinationOf(route.name, 1);
        const to = App.destinationOf(route.name, 0);
        const ends = from && to ? `${from} ↔ ${to}` : App.titleCase(route.name);

        const count = this.lineCounts.has(String(route.id)) ? this.lineCounts.get(String(route.id)) : undefined;
        const live = count === undefined ? '<span class="fav-muted">A carregar...</span>'
            : count === null ? '<span class="fav-muted">Sem dados</span>'
            : count === 0 ? '<span class="fav-muted">Sem autocarros agora</span>'
            : `<span class="fav-time live"><span class="live-dot" aria-hidden="true"></span>${count} em circulação</span>`;

        return `
            <button type="button" class="fav-card fav-card-line" data-fav-line="${App.escapeHTML(String(route.id))}"
                    aria-label="Linha ${App.escapeHTML(route.nameShort)}: ver paragens no mapa">
                <span class="fav-card-head">
                    ${this.sign(route)}
                    <span class="fav-chev" aria-hidden="true">›</span>
                </span>
                <span class="fav-card-ends">${App.escapeHTML(ends)}</span>
                <span class="fav-card-times">${live}</span>
            </button>
        `;
    },

    // ---------- Actions ----------

    onClick(e) {
        if (e.target.closest('[data-fav-refresh]')) {
            this.forceRefresh();
            return;
        }
        if (e.target.closest('[data-fav-search]')) {
            StopsMap.startSearch();
            return;
        }
        if (e.target.closest('[data-fav-add]')) {
            StopsMap.startAddMode();
            return;
        }
        if (e.target.closest('[data-fav-swap]')) {
            this.swapped = !this.swapped;
            this.render();
            this.refreshData();
            return;
        }
        if (e.target.closest('[data-fav-manage]')) {
            App.tabBeforeSettings = 'stops'; // "← Voltar" comes back here
            App.showTab('settings'); // Favorites list: edit (name, lines, daily trip), reorder, remove
            return;
        }

        const unpin = e.target.closest('[data-fav-unpin]');
        if (unpin) {
            Storage.toggleLinePin(unpin.getAttribute('data-fav-unpin'));
            this.render();
            return;
        }

        const line = e.target.closest('[data-fav-line]');
        if (line) {
            App.setRouteFilter(line.getAttribute('data-fav-line'));
            StopsMap.scrollToMap();
            return;
        }

        const card = e.target.closest('[data-fav-stop]');
        if (card) {
            const fav = Storage.getFavorite(card.getAttribute('data-fav-stop'));
            if (!fav || !App.groupByStopId.get(fav.id)) return;
            // Stop page, only the favorite's lines; on a live time, with that line's map open
            const live = e.target.closest('[data-fav-live]');
            App.selectStop(fav.id, { routeIds: fav.routeIds, liveKey: live && live.getAttribute('data-fav-live') });
        }
    }
};

window.FavHome = FavHome;
