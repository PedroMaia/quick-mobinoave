/**
 * MAVE Bus Tracking - Main Application
 */

const App = {
    stops: [],           // Cached stops data (one per side of the road, as the API returns them)
    stopsById: new Map(), // Stop lookup by ID
    stopGroups: [],      // Stops merged by name + proximity: what the lists show
    groupByStopId: new Map(), // Any member stop ID -> its group
    GROUP_MAX_METERS: 500,    // Same-name stops further apart than this stay separate
    routes: [],          // Active routes (bus lines)
    routeStopsCache: {}, // routeId -> ordered array of stop IDs
    selectedRouteId: null, // Active bus line filter
    routeFilterRequest: 0, // Guards against out-of-order route loads
    currentStop: null,   // Currently selected stop
    currentRoutes: [],   // Routes (with live data) shown in the stop page
    refreshInterval: null, // Auto-refresh interval ID
    activeTab: 'stops',  // Key of VIEWS (the app opens on the Paragens tab)
    tabBeforeSettings: 'stops', // Where "← Voltar" in Definições goes back to
    tabBeforeHelp: 'stops',     // Same for Ajuda
    stopsReady: null,    // Promise for the initial stops load (used by Nearby)
    favoriteRouteFilter: null, // Lines to show when the stop was opened from a filtered favorite
    showAllRoutes: false,      // "Mostrar todas as linhas" pressed on a filtered favorite
    favoriteEditor: null,      // { stopId, onSave } while the favorite dialog is open
    openTrips: new Set(),      // Route card keys whose "Viagens de hoje" panel is open
    ROUTE_SORT_KEY: 'mave_stop_sort',
    ROUTE_SORTS: ['next', 'line', 'live'], // Next bus first, line number, only live buses
    routeSort: 'next',

    // Main tabs -> view element and the module that drives it
    VIEWS: {
        stops: { el: 'stopListView', title: 'Paragens', module: () => StopsMap },
        nearby: { el: 'nearbyView', title: 'Perto', module: () => Nearby },
        map: { el: 'liveMapView', title: 'Mapa', module: () => LiveMap },
        lines: { el: 'linesView', title: 'Linhas', module: () => Lines },
        timetable: { el: 'timetableView', title: 'Horários', module: () => Timetable },
        settings: { el: 'settingsView', title: 'Definições', module: () => Settings }, // Opened from the header gear, not a tab
        help: { el: 'helpView', title: 'Ajuda', module: () => Help } // Opened from the header "?", not a tab
    },

    /**
     * Initialize the application
     */
    async init() {
        console.log('Initializing MAVE Bus Tracking...');

        // Drop the old "recent stops" cookie
        Storage.clearLegacyData();

        // Set up event listeners
        this.setupEventListeners();
        this.registerServiceWorker();
        Alerts.init();
        Install.init();
        Onboarding.init(); // Welcome page on the first visit

        // Load stops and bus lines from API
        this.stopsReady = this.loadStops();
        await Promise.all([this.stopsReady, this.loadRoutes()]);

        // Show the start tab (Paragens)
        this.showStopListView();

        // Deep link from a notification: ?stop=<id>
        const linkedStopId = new URLSearchParams(location.search).get('stop');
        if (linkedStopId) {
            history.replaceState(null, '', location.pathname);
            this.selectStop(linkedStopId);
        }
    },

    /**
     * Service worker: needed for notifications on Android and to install the app
     */
    registerServiceWorker() {
        if (!('serviceWorker' in navigator)) return;

        navigator.serviceWorker.register('sw.js').catch(error => {
            console.error('Service worker registration failed:', error);
        });

        // Notification tapped while the app was already open
        navigator.serviceWorker.addEventListener('message', (e) => {
            if (e.data && e.data.type === 'open-stop') {
                this.selectStop(e.data.stopId);
            }
        });
    },

    /**
     * Set up event listeners
     */
    setupEventListeners() {
        // Sort menu of the stop page
        this.routeSort = this.loadRouteSort();
        this.updateSortMenu();
        document.getElementById('routesSortMenu').addEventListener('click', (e) => {
            const item = e.target.closest('[data-sort]');
            if (item) this.setRouteSort(item.getAttribute('data-sort'));
        });


        // Route card buttons: alert and live map
        document.getElementById('routesList').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;

            if (btn.getAttribute('data-action') === 'sort-next') {
                this.setRouteSort('next');
                return;
            }

            if (btn.getAttribute('data-action') === 'toggle-routes') {
                this.showAllRoutes = !this.showAllRoutes;
                this.renderRoutes(this.currentRoutes);
                return;
            }

            // Each card is one line at one side of the road
            const route = this.currentRoutes.find(r => r.key === btn.getAttribute('data-key'));
            if (!route) return;

            const action = btn.getAttribute('data-action');
            if (action === 'trips') {
                if (this.openTrips.has(route.key)) {
                    this.openTrips.delete(route.key);
                    this.renderRoutes(this.currentRoutes);
                } else {
                    this.openTrips.add(route.key);
                    this.loadTrips(route);
                }
            } else if (action === 'trips-retry') {
                this.loadTrips(route, true);
            } else if (action === 'alert') {
                Alerts.openDialog(route, route.stop);
            } else if (action === 'line-map') {
                // Bus already passed this stop: show the whole line on the Mapa tab
                this.showTab('map');
                LiveMap.setLineFilter([String(route.id)]);
            } else {
                BusMap.open(route, route.stop);
            }
        });

        // Main tabs
        document.querySelectorAll('#mainTabs [data-tab]').forEach(tab => {
            tab.addEventListener('click', () => {
                const name = tab.getAttribute('data-tab');
                const onStopPage = document.getElementById('stopDetailView').style.display !== 'none';
                // Tapping the tab you're already on scrolls back to the top (as on iPhone)
                if (name === this.activeTab && !onStopPage) {
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                    return;
                }
                this.showTab(name);
                window.scrollTo({ top: 0 });
            });
        });

        // Header gear: Definições as its own page
        document.getElementById('settingsBtn').addEventListener('click', () => {
            const onSettings = this.activeTab === 'settings' &&
                document.getElementById('stopDetailView').style.display === 'none';
            if (onSettings) {
                this.showTab(this.tabBeforeSettings);
                return;
            }
            // From a stop page, Voltar goes back to the tab that stop was opened from
            this.tabBeforeSettings = this.activeTab === 'settings' ? 'stops'
                : this.activeTab === 'help' ? this.tabBeforeHelp : this.activeTab;
            this.showTab('settings');
            window.scrollTo({ top: 0 });
        });
        document.getElementById('settingsBack').addEventListener('click', () => {
            this.showTab(this.tabBeforeSettings);
        });

        // Header "?": Ajuda, same behaviour as the gear
        document.getElementById('helpBtn').addEventListener('click', () => {
            const onHelp = this.activeTab === 'help' &&
                document.getElementById('stopDetailView').style.display === 'none';
            if (onHelp) {
                this.showTab(this.tabBeforeHelp);
                return;
            }
            this.tabBeforeHelp = this.activeTab === 'help' ? 'stops'
                : this.activeTab === 'settings' ? this.tabBeforeSettings : this.activeTab;
            this.showTab('help');
            window.scrollTo({ top: 0 });
        });
        document.getElementById('helpBack').addEventListener('click', () => {
            this.showTab(this.tabBeforeHelp);
        });

        // Favorite dialog
        document.getElementById('favoriteSaveBtn').addEventListener('click', () => this.saveFavoriteEditor());
        document.getElementById('favoriteAllLines').addEventListener('change', (e) => {
            document.querySelectorAll('#favoriteLines input[type="checkbox"]').forEach(box => {
                box.checked = e.target.checked;
            });
        });
        document.getElementById('favoriteLines').addEventListener('change', () => {
            const boxes = [...document.querySelectorAll('#favoriteLines input[type="checkbox"]')];
            document.getElementById('favoriteAllLines').checked = boxes.every(box => box.checked);
        });
    },

    /**
     * Switch between the main tabs
     * @param {string} name - Key of VIEWS
     */
    showTab(name) {
        this.activeTab = this.VIEWS[name] ? name : 'stops';
        this.showStopListView();
    },

    /**
     * Show the current page's name in the header and the browser tab
     * @param {string} title - Page name (pt-PT)
     */
    setHeaderTitle(title) {
        document.getElementById('appTitle').textContent = title;
        document.title = `${title} · MAVE`;
    },

    /**
     * One live arrival: green dot, "4 min" / "A chegar" / "Atrasado", and "sim" for a simulated bus
     * @param {object} arrival - From MaveAPI.getArrivalsAtStops
     * @param {string} className - 'fav-time' or 'sheet-time'
     */
    liveTimeHTML(arrival, className) {
        const text = arrival.late ? 'Atrasado'
            : arrival.dueInMinutes === 0 ? 'A chegar'
            : `${arrival.waiting ? '~' : ''}${arrival.dueInMinutes} min`;
        const simulated = String(arrival.vehicleId).startsWith('sim-');
        return `<span class="${className} live${arrival.late ? ' late' : ''}"><span class="live-dot" aria-hidden="true"></span>${text}${simulated ? '<span class="sim-tag" title="Autocarro simulado">sim</span>' : ''}</span>`;
    },

    /**
     * Age of some data, e.g. "5 s" or "3 min"
     * @param {number} at - Timestamp (ms)
     */
    ageText(at) {
        const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
        return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`;
    },

    /**
     * Open the Paragens tab filtered to one line (from the Lines tab and the live map)
     * @param {string} routeId - Route ID
     */
    showRouteStops(routeId) {
        this.activeTab = 'stops';
        this.showStopListView();
        this.setRouteFilter(routeId);
        window.scrollTo({ top: 0 });
    },

    /**
     * Load all stops from API and cache
     */
    async loadStops() {
        try {
            StopsMap.setStatus('A carregar paragens...', { loading: true });

            this.stops = await MaveAPI.getStops();
            console.log(`Loaded ${this.stops.length} stops`);

            // Sort alphabetically by name
            this.stops.sort((a, b) => a.name.localeCompare(b.name, 'pt'));
            this.stopsById = new Map(this.stops.map(stop => [stop.id, stop]));
            this.buildStopGroups();

            // Favorites saved on either side now point at the merged stop
            Storage.remapFavorites(id => {
                const group = this.groupByStopId.get(id);
                return group && group.id;
            });

            // Display stops (respecting any active filters)
            StopsMap.setStatus(null);
            this.applyFilters();

            // Hide connection error if it was showing
            this.hideConnectionError();

        } catch (error) {
            this.showConnectionError();
            StopsMap.setStatus('Não foi possível carregar as paragens.', { retry: 'App.loadStops()' });
            console.error('Error loading stops:', error);
        }
    },

    /**
     * Merge stops with the same name that are close together (one per side of the road)
     * into groups: { id, name, nameShort, position, stops: [members] }
     */
    buildStopGroups() {
        const byName = new Map();
        this.stops.forEach(stop => {
            const key = stop.name.trim().toLowerCase();
            if (!byName.has(key)) byName.set(key, []);
            byName.get(key).push(stop);
        });

        const groups = [];
        byName.forEach(stops => {
            const clusters = [];
            stops.forEach(stop => {
                const cluster = clusters.find(c => Geo.distanceMeters(
                    c[0].position.lat, c[0].position.lon, stop.position.lat, stop.position.lon
                ) <= this.GROUP_MAX_METERS);
                if (cluster) cluster.push(stop);
                else clusters.push([stop]);
            });

            clusters.forEach(members => {
                // Smallest ID first: stable group ID for favorites and links
                members.sort((a, b) => (parseInt(a.id) || 0) - (parseInt(b.id) || 0) || String(a.id).localeCompare(String(b.id)));
                groups.push({
                    id: members[0].id,
                    name: members[0].name,
                    nameShort: members.map(s => s.nameShort).join(' · '),
                    position: members[0].position,
                    stops: members
                });
            });
        });

        groups.sort((a, b) => a.name.localeCompare(b.name, 'pt'));
        this.stopGroups = groups;
        this.groupByStopId = new Map();
        groups.forEach(group => group.stops.forEach(stop => this.groupByStopId.set(stop.id, group)));
    },

    /**
     * Load active bus lines and fill the line filter
     */
    async loadRoutes() {
        try {
            this.routes = await MaveAPI.getRoutes();

            // Sort numerically by bus number
            this.routes.sort((a, b) => {
                const numA = parseInt(a.nameShort) || 0;
                const numB = parseInt(b.nameShort) || 0;
                return numA - numB || a.nameShort.localeCompare(b.nameShort, 'pt');
            });

        } catch (error) {
            // Line filter is optional: StopsMap hides it and the rest of the app keeps working
            console.error('Error loading routes:', error);
            this.routes = [];
        }
        StopsMap.renderFilterPanel();
        FavHome.render(); // Pinned line cards need the line names
    },

    /**
     * Set (or clear) the active bus line filter
     * @param {string|null} routeId - Route ID, or null to show all stops
     */
    async setRouteFilter(routeId) {
        const requestId = ++this.routeFilterRequest;

        if (routeId && !this.routeStopsCache[routeId]) {
            StopsMap.setStatus('A carregar paragens da linha...', { loading: true });

            try {
                this.routeStopsCache[routeId] = await MaveAPI.getRouteStops(routeId);
                this.hideConnectionError();
            } catch (error) {
                if (requestId !== this.routeFilterRequest) return;
                console.error('Error loading route stops:', error);
                // Route IDs come from the API: keep only safe characters in the inline handler
                const safeId = String(routeId).replace(/[^\w-]/g, '');
                StopsMap.setStatus('Não foi possível carregar as paragens desta linha.', {
                    retry: `App.setRouteFilter('${safeId}')`
                });
                return;
            }
            if (requestId === this.routeFilterRequest) StopsMap.setStatus(null);
        }

        // Ignore stale responses if the user picked another line meanwhile
        if (requestId !== this.routeFilterRequest) return;

        this.selectedRouteId = routeId;
        this.applyFilters();
    },

    /**
     * Apply the bus line filter, then draw the stops on the Paragens map
     */
    applyFilters() {
        let stops = this.stopGroups;

        // Bus line filter: only that line's stops, in route order (each merged stop once)
        if (this.selectedRouteId && this.routeStopsCache[this.selectedRouteId]) {
            const seen = new Set();
            stops = [];
            this.routeStopsCache[this.selectedRouteId].forEach(id => {
                const group = this.groupByStopId.get(id);
                if (group && !seen.has(group.id)) {
                    seen.add(group.id);
                    stops.push(group);
                }
            });
        }

        StopsMap.render(stops);
    },

    /**
     * Handle stop selection
     * @param {string} stopId - Selected stop ID
     * @param {object} options - { routeIds: only show these lines (filtered favorite),
     *   liveKey: key of the route card whose live map opens above the list, if it still has a bus }
     */
    async selectStop(stopId, options = {}) {
        // Any side's ID opens the merged stop (alerts and notifications keep the side's ID)
        const stop = this.groupByStopId.get(stopId);
        if (!stop) return;

        this.currentStop = stop;
        this.favoriteRouteFilter = options.routeIds && options.routeIds.length > 0 ? options.routeIds.map(String) : null;
        this.showAllRoutes = false;
        console.log('Selected stop:', stop);

        // Load and show stop details
        await this.loadStopDetails();

        // Left the page or opened another stop while it loaded: no map
        if (!options.liveKey || this.currentStop !== stop ||
            document.getElementById('stopDetailView').style.display === 'none') return;
        const route = this.currentRoutes.find(r => r.key === options.liveKey);
        if (route && route.liveData && route.liveData.length > 0) BusMap.open(route, route.stop);
    },

    /**
     * Small line badges for a favorite limited to some lines
     * @param {object} fav - Favorite
     * @returns {string} - HTML ('' when it shows all lines)
     */
    favoriteLineBadges(fav) {
        if (!fav.routeIds || fav.routeIds.length === 0) return '';

        return fav.routeIds.map(id => {
            const route = this.routes.find(r => String(r.id) === String(id));
            const color = (route && route.color) || '6c757d';
            const label = route ? route.nameShort : id;
            return `<span class="badge favorite-line-badge" style="background-color: #${this.escapeHTML(color)}">${this.escapeHTML(label)}</span>`;
        }).join('');
    },

    /**
     * "Todas as linhas" or "Linhas 101, 105" for a favorite
     * @param {object} fav - Favorite
     * @returns {string} - Escaped text
     */
    favoriteLinesText(fav) {
        if (!fav.routeIds || fav.routeIds.length === 0) return 'Todas as linhas';

        const names = fav.routeIds.map(id => {
            const route = this.routes.find(r => String(r.id) === String(id));
            return route ? route.nameShort : id;
        });
        return this.escapeHTML(`${names.length === 1 ? 'Linha' : 'Linhas'} ${names.join(', ')}`);
    },

    /**
     * Update the favorite toggle (and edit button) in the stop detail view
     */
    renderFavoriteToggle() {
        const btn = document.getElementById('favoriteToggle');
        if (!btn || !this.currentStop) return;

        const favorite = Storage.getFavorite(this.currentStop.id);
        const isFavorite = Boolean(favorite);
        btn.classList.toggle('active', isFavorite);
        // Heart icon: filled when favorite, outline otherwise
        btn.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.7 4.5c2.1 0 3.6 1.2 5.3 3.1 1.7-1.9 3.2-3.1 5.3-3.1 3.7 0 5.8 3.9 4.3 7.3C19.5 16.4 12 21 12 21z"
                fill="${isFavorite ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
        </svg>`;
        const label = isFavorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos';
        btn.setAttribute('aria-label', label);
        btn.setAttribute('title', label);
        btn.setAttribute('aria-pressed', isFavorite ? 'true' : 'false');

        const editBtn = document.getElementById('favoriteEdit');
        if (editBtn) editBtn.style.display = isFavorite ? '' : 'none';

        const info = document.getElementById('favoriteInfo');
        if (info) {
            const custom = isFavorite && (favorite.label || (favorite.routeIds && favorite.routeIds.length > 0));
            info.innerHTML = custom
                ? `⭐ ${this.escapeHTML(Storage.favoriteLabel(favorite))} · ${this.favoriteLinesText(favorite)}`
                : '';
        }
    },

    /**
     * Open the dialog to rename a favorite and pick the lines it shows
     * @param {string} stopId - Favorite stop ID
     * @param {Function} onSave - Called after saving
     */
    async openFavoriteEditor(stopId, onSave = null) {
        const fav = Storage.getFavorite(stopId);
        if (!fav) return;
        this.favoriteEditor = { stopId, onSave };

        document.getElementById('favoriteModalStop').textContent = fav.name;
        const nameInput = document.getElementById('favoriteName');
        nameInput.value = Storage.favoriteLabel(fav);
        nameInput.placeholder = fav.name;
        document.getElementById('favoriteCommute').value = fav.commute || '';

        const linesBox = document.getElementById('favoriteLines');
        const allBox = document.getElementById('favoriteAllLines');
        const saveBtn = document.getElementById('favoriteSaveBtn');
        bootstrap.Modal.getOrCreateInstance(document.getElementById('favoriteModal')).show();

        // Lines serving the stop: already loaded on its page, otherwise fetch them
        let routes;
        if (this.currentStop && this.currentStop.id === stopId && this.currentRoutes.length > 0) {
            routes = this.currentRoutes;
        } else {
            linesBox.innerHTML = '<p class="small text-muted mb-0">A carregar linhas...</p>';
            saveBtn.disabled = true;
            try {
                const group = this.groupByStopId.get(stopId);
                routes = group ? await this.loadGroupRoutes(group) : await MaveAPI.getStopRoutes(stopId);
            } catch (error) {
                console.error('Error loading favorite lines:', error);
                routes = [];
            }
            saveBtn.disabled = false;
            // Dialog was reopened for another stop meanwhile
            if (!this.favoriteEditor || this.favoriteEditor.stopId !== stopId) return;
        }

        // A line serving both sides of the road is listed once
        const uniqueRoutes = new Map();
        routes.forEach(route => {
            if (!uniqueRoutes.has(String(route.id))) uniqueRoutes.set(String(route.id), route);
        });
        routes = [...uniqueRoutes.values()].sort((a, b) => (parseInt(a.nameShort) || 0) - (parseInt(b.nameShort) || 0));
        const chosen = new Set((fav.routeIds || []).map(String));
        const all = chosen.size === 0;

        if (routes.length === 0) {
            linesBox.innerHTML = '<p class="small text-muted mb-0">Não foi possível carregar as linhas desta paragem.</p>';
            allBox.checked = true;
            allBox.disabled = true;
            return;
        }
        allBox.disabled = false;
        allBox.checked = all;

        linesBox.innerHTML = routes.map(route => {
            const id = this.escapeHTML(String(route.id));
            return `
                <input type="checkbox" class="btn-check" id="favLine${id}" value="${id}" autocomplete="off" ${all || chosen.has(String(route.id)) ? 'checked' : ''}>
                <label class="btn btn-sm btn-outline-secondary favorite-line-option" for="favLine${id}">
                    <span class="badge" style="background-color: #${this.escapeHTML(route.color || '6c757d')}">${this.escapeHTML(route.nameShort)}</span>
                </label>
            `;
        }).join('');
    },

    /**
     * Save the favorite dialog
     */
    saveFavoriteEditor() {
        if (!this.favoriteEditor) return;
        const { stopId, onSave } = this.favoriteEditor;

        const boxes = [...document.querySelectorAll('#favoriteLines input[type="checkbox"]')];
        const checked = boxes.filter(box => box.checked).map(box => box.value);

        if (boxes.length > 0 && checked.length === 0) {
            alert('Escolha pelo menos uma linha.');
            return;
        }

        // All lines ticked = no filter (new lines at the stop show up too)
        const routeIds = checked.length === boxes.length ? [] : checked;
        Storage.updateFavorite(stopId, {
            label: document.getElementById('favoriteName').value,
            commute: document.getElementById('favoriteCommute').value,
            ...(boxes.length > 0 ? { routeIds } : {})
        });

        bootstrap.Modal.getOrCreateInstance(document.getElementById('favoriteModal')).hide();
        this.favoriteEditor = null;

        // Apply to the stop page right away
        if (this.currentStop && this.currentStop.id === stopId &&
            document.getElementById('stopDetailView').style.display !== 'none') {
            const fav = Storage.getFavorite(stopId);
            this.favoriteRouteFilter = fav && fav.routeIds ? fav.routeIds : null;
            this.showAllRoutes = false;
            this.renderFavoriteToggle();
            if (this.currentRoutes.length > 0) this.renderRoutes(this.currentRoutes);
        }

        if (onSave) onSave();
        FavHome.render(); // Name, lines or daily trip may have changed
    },

    /**
     * Show the active tab
     */
    showStopListView() {
        // Clear refresh interval when leaving detail view
        if (this.refreshInterval) {
            clearInterval(this.refreshInterval);
            this.refreshInterval = null;
        }
        BusMap.destroy();
        StopMap.destroy();

        // Definições: the tab bar stays (no tab highlighted), gear shown as pressed
        const onSettings = this.activeTab === 'settings';
        const gear = document.getElementById('settingsBtn');
        gear.classList.toggle('active', onSettings);
        gear.setAttribute('aria-pressed', onSettings ? 'true' : 'false');
        const helpBtn = document.getElementById('helpBtn');
        helpBtn.classList.toggle('active', this.activeTab === 'help');
        helpBtn.setAttribute('aria-pressed', this.activeTab === 'help' ? 'true' : 'false');
        document.getElementById('stopDetailView').style.display = 'none';
        Object.entries(this.VIEWS).forEach(([name, view]) => {
            document.getElementById(view.el).style.display = name === this.activeTab ? 'block' : 'none';
        });

        document.querySelectorAll('#mainTabs [data-tab]').forEach(tab => {
            const active = tab.getAttribute('data-tab') === this.activeTab;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        this.setHeaderTitle(this.VIEWS[this.activeTab].title);

        // The live maps poll: stop them whenever they're off screen
        if (this.activeTab !== 'map') LiveMap.hide();
        if (this.activeTab !== 'stops') StopsMap.hide();
        if (this.activeTab !== 'lines') RouteMap.destroy();

        this.VIEWS[this.activeTab].module().show();
    },

    /**
     * Load stop details (routes and schedules)
     */
    async loadStopDetails() {
        // Switch to detail view (the bottom tab bar stays; its tab leaves the stop page)
        Object.values(this.VIEWS).forEach(view => {
            document.getElementById(view.el).style.display = 'none';
        });
        document.getElementById('stopDetailView').style.display = 'block';
        this.setHeaderTitle('Paragem');
        document.getElementById('settingsBtn').classList.remove('active');
        document.getElementById('settingsBtn').setAttribute('aria-pressed', 'false');
        document.getElementById('helpBtn').classList.remove('active');
        document.getElementById('helpBtn').setAttribute('aria-pressed', 'false');
        LiveMap.hide();
        StopsMap.hide();
        RouteMap.destroy();

        // Clear any existing refresh interval
        if (this.refreshInterval) {
            clearInterval(this.refreshInterval);
            this.refreshInterval = null;
        }
        BusMap.destroy();
        StopMap.destroy();
        this.currentRoutes = [];
        this.openTrips.clear();
        document.getElementById('routesToolbar').style.display = 'none';
        // Drop the previous stop's cards so their buttons can't act on the new stop
        document.getElementById('routesList').innerHTML = '';

        // Show stop info
        const stopInfo = document.getElementById('stopInfo');
        stopInfo.innerHTML = `
            <div class="card mb-3">
                <div class="card-body">
                    <div class="d-flex align-items-start gap-2">
                        <button id="backButton" type="button" class="btn icon-btn flex-shrink-0" aria-label="Voltar" title="Voltar">
                            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M15 5l-7 7 7 7"/>
                            </svg>
                        </button>
                        <h5 class="card-title mb-0 align-self-center flex-grow-1" style="min-width: 0;">${this.escapeHTML(this.currentStop.name)}</h5>
                        <div class="d-flex gap-1 flex-shrink-0">
                            <button id="favoriteEdit" type="button" class="btn icon-btn" aria-label="Nome e linhas" title="Nome e linhas" style="display: none;">
                                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                    <path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>
                                </svg>
                            </button>
                            <button id="favoriteToggle" type="button" class="btn icon-btn favorite-toggle" aria-pressed="false"></button>
                        </div>
                    </div>
                    <p id="favoriteInfo" class="small text-muted mb-0 mt-2"></p>
                </div>
            </div>
        `;

        this.renderFavoriteToggle();
        document.getElementById('backButton').addEventListener('click', () => {
            this.showStopListView();
        });
        document.getElementById('favoriteToggle').addEventListener('click', () => {
            Storage.toggleFavorite(this.currentStop);
            // Unfavorited: drop its line filter
            if (!Storage.isFavorite(this.currentStop.id) && this.favoriteRouteFilter) {
                this.favoriteRouteFilter = null;
                if (this.currentRoutes.length > 0) this.renderRoutes(this.currentRoutes);
            }
            this.renderFavoriteToggle();
        });
        document.getElementById('favoriteEdit').addEventListener('click', () => {
            this.openFavoriteEditor(this.currentStop.id);
        });

        // Map of the stop (not awaited: routes load in parallel)
        StopMap.open(this.currentStop);

        // Load routes and live data
        await this.refreshStopData();

        // Set up auto-refresh every 20 seconds
        this.refreshInterval = setInterval(() => {
            this.refreshStopData();
        }, 20000);
    },

    /**
     * Refresh stop data (routes + live countdowns)
     */
    async refreshStopData() {
        const routesList = document.getElementById('routesList');

        // Show loading spinner only on first load, not on auto-refresh
        if (!routesList.querySelector('.route-card')) {
            this.showLoading('routesList', 'A carregar rotas...');
        }

        const stop = this.currentStop;

        try {
            // Load routes for every side of the road of this stop
            const routes = await this.loadGroupRoutes(stop);
            console.log(`Loaded ${routes.length} routes for stop`);

            // Load live data for each route
            const routesWithLiveData = await this.enrichRoutesWithLiveData(routes);

            // Another stop was opened meanwhile: drop this stale result
            if (stop !== this.currentStop || document.getElementById('stopDetailView').style.display === 'none') return;

            this.renderRoutes(routesWithLiveData);
            BusMap.refresh(routesWithLiveData);

            // Hide connection error if it was showing
            this.hideConnectionError();

        } catch (error) {
            this.showConnectionError();
            document.getElementById('routesToolbar').style.display = 'none';
            this.showError('routesList', `
                <p>Não foi possível carregar as rotas.</p>
                <button class="btn btn-primary btn-sm mt-2" onclick="App.refreshStopData()">
                    Tentar novamente
                </button>
            `);
            console.error('Error loading routes:', error);
        }
    },

    /**
     * Enrich routes with live vehicle countdown data
     * @param {Array} routes - Routes serving the stop
     * @returns {Promise<Array>} - Routes with live data added
     */
    async enrichRoutesWithLiveData(routes) {
        // One lookup per line, even when it serves both sides of the road
        const byLine = new Map();
        routes.forEach(route => {
            const id = String(route.id);
            if (!byLine.has(id)) byLine.set(id, []);
            byLine.get(id).push(route);
        });

        await Promise.all([...byLine.entries()].map(async ([routeId, lineRoutes]) => {
            try {
                const result = await MaveAPI.getArrivalsAtStops(routeId, lineRoutes.map(r => r.stop.id));
                lineRoutes.forEach(route => {
                    const entry = result.get(String(route.stop.id));
                    route.liveData = entry ? entry.arrivals : [];
                    route.passed = entry ? entry.passed : [];
                });
            } catch (error) {
                console.error(`Error enriching route ${routeId}:`, error);
                lineRoutes.forEach(route => {
                    route.liveData = [];
                    route.passed = [];
                });
            }
        }));

        return routes;
    },

    /**
     * Lines serving every side of a merged stop, each tagged with its side
     * @param {object} group - Stop group { stops: [members] }
     * @returns {Promise<Array>} - Routes with { stop, key, direction, destination ('' when unknown) }
     */
    async loadGroupRoutes(group) {
        const members = group.stops || [group];
        const perSide = await Promise.all(members.map(async (member) => {
            const routes = await MaveAPI.getStopRoutes(member.id);
            return Promise.all(routes.map(async (route) => {
                let direction = this.mainDirection(route.journeys);
                let destination = this.destinationOf(route.name, direction);
                if (!destination) {
                    // No trips left today, or a name without both ends: look at the line's full trips
                    const side = await Schedule.directionAt(route.id, member.id).catch(error => {
                        console.error(`Error finding the direction of line ${route.id}:`, error);
                        return null;
                    });
                    if (side) {
                        direction = side.direction;
                        destination = this.destinationOf(route.name, direction) || side.destination;
                    }
                }
                return { ...route, stop: member, key: `${member.id}:${route.id}`, direction, destination };
            }));
        }));
        return perSide.flat();
    },

    /**
     * Most common journey direction (0 or 1) of a line at one side of the road
     * @param {Array} journeys
     * @returns {number|null}
     */
    mainDirection(journeys) {
        if (!journeys || journeys.length === 0) return null;
        const counts = [0, 0];
        journeys.forEach(j => {
            if (j.direction === 0 || j.direction === 1) counts[j.direction]++;
        });
        if (counts[0] === 0 && counts[1] === 0) return null;
        return counts[1] > counts[0] ? 1 : 0;
    },

    /**
     * "Sentido Famalicão (Estação Rodoviária)" for a line at one side of a merged stop
     * @param {object} route - Route from loadGroupRoutes
     * @returns {string} - Plain text ('' when the stop has a single side)
     */
    directionLabel(route) {
        if (!this.currentStop || !this.currentStop.stops || this.currentStop.stops.length < 2) return '';

        if (route.destination) return `Sentido ${route.destination}`;
        // Unknown, or the line stops here both ways: tell the sides apart by the stop's code (as on the map)
        return route.stop.nameShort ? `Paragem ${route.stop.nameShort}` : '';
    },

    /**
     * Where a trip is heading, from the line name and the trip direction
     * @param {string} routeName - "ORIGIN - DESTINATION VIA ..."
     * @param {number|null} direction - 0 = origin → destination, 1 = back
     * @returns {string} - "Famalicão (Estação Rodoviária)", or '' when unknown
     */
    destinationOf(routeName, direction) {
        if (direction !== 0 && direction !== 1) return '';
        const ends = String(routeName || '').replace(/\s+VIA\s+.*$/i, '').split(/\s+-\s+/);
        return ends.length === 2 ? this.titleCase(ends[direction === 0 ? 1 : 0]) : '';
    },

    /**
     * "Passou há ~12 min · → Famalicão" for the bus that last passed this stop
     * @param {object} route - Route with passed[] from enrichRoutesWithLiveData
     * @returns {string} - Plain text, or '' when none
     */
    passedLabel(route) {
        const last = route.passed && route.passed[0];
        if (!last) return '';

        const now = new Date();
        const nowSeconds = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
        const minutes = Math.max(1, Math.round((nowSeconds - last.passedAt) / 60));
        const destination = this.destinationOf(route.name, last.direction);
        // "~": the time is the timetable's, the bus may have been a bit early or late
        return `Passou há ~${minutes} min${destination ? ` · → ${destination}` : ''}`;
    },

    /**
     * "FAMALICÃO (ESTAÇÃO RODOVIÁRIA)" -> "Famalicão (Estação Rodoviária)"
     */
    titleCase(text) {
        const small = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);
        return text.toLowerCase().replace(/[\p{L}.]+/gu, (word, offset) =>
            offset > 0 && small.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)
        );
    },

    /**
     * Render routes for current stop
     * @param {Array} routes - Array of route objects with journeys and live data
     */
    renderRoutes(routes) {
        const routesList = document.getElementById('routesList');

        const toolbar = document.getElementById('routesToolbar');

        if (routes.length === 0) {
            toolbar.style.display = 'none';
            routesList.innerHTML = `
                <div class="alert alert-warning">
                    <p class="mb-0">Sem rotas disponíveis para esta paragem.</p>
                </div>
            `;
            return;
        }

        // Filtered bus line first, then the chosen order
        const isLive = r => Boolean(r.liveData && r.liveData.length > 0);
        const byLine = (a, b) => {
            const numA = parseInt(a.nameShort) || 0;
            const numB = parseInt(b.nameShort) || 0;
            // Same line on both sides of the road: outbound first
            return numA - numB || String(a.nameShort).localeCompare(String(b.nameShort), 'pt') ||
                (a.direction ?? 2) - (b.direction ?? 2);
        };
        const byNext = (a, b) => {
            const minA = this.minutesToNext(a);
            const minB = this.minutesToNext(b);
            if (minA !== minB) return minA < minB ? -1 : 1;
            if (isLive(a) !== isLive(b)) return isLive(a) ? -1 : 1;
            return byLine(a, b);
        };
        routes.sort((a, b) => {
            if (this.selectedRouteId) {
                const selA = a.id === this.selectedRouteId;
                const selB = b.id === this.selectedRouteId;
                if (selA !== selB) return selA ? -1 : 1;
            }
            return this.routeSort === 'line' ? byLine(a, b) : byNext(a, b);
        });

        const now = new Date();
        const timeStr = now.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });

        // Opened from a favorite limited to some lines: show only those (unless none still serve the stop)
        let visible = routes;
        let toggleHTML = '';
        if (this.favoriteRouteFilter) {
            const wanted = new Set(this.favoriteRouteFilter);
            const matching = routes.filter(r => wanted.has(String(r.id)));
            const hidden = routes.length - matching.length;

            if (matching.length > 0 && hidden > 0) {
                if (!this.showAllRoutes) visible = matching;
                toggleHTML = `
                    <button type="button" class="btn btn-sm btn-outline-secondary w-100 mb-3" data-action="toggle-routes">
                        ${this.showAllRoutes ? '⭐ Mostrar só as linhas do favorito' : `Mostrar todas as linhas (+${hidden})`}
                    </button>
                `;
            }
        }

        // "Só em directo": only lines with a live bus
        let emptyLiveHTML = '';
        if (this.routeSort === 'live') {
            visible = visible.filter(isLive);
            if (visible.length === 0) {
                emptyLiveHTML = `
                    <div class="alert alert-light border">
                        <p class="mb-2">Sem autocarros em directo agora.</p>
                        <button type="button" class="btn btn-sm btn-outline-primary" data-action="sort-next">Mostrar todas</button>
                    </div>
                `;
            }
        }

        const routesHTML = visible.map(route => {
            const nextJourneys = this.getNextJourneys(route.journeys, 3);
            const hasLiveData = route.liveData && route.liveData.length > 0;
            const direction = this.directionLabel(route);
            const passed = this.passedLabel(route);
            const key = this.escapeHTML(route.key);
            const tripsOpen = this.openTrips.has(route.key);

            return `
                <div class="card mb-3 route-card">
                    <div class="card-body">
                        <div class="route-head">
                            <span class="line-sign" style="background-color: #${route.color || '6c757d'}">${this.escapeHTML(route.nameShort)}</span>
                            <div class="route-head-text">
                                ${direction ? `<p class="route-direction">${this.escapeHTML(direction)}</p>` : ''}
                                <p class="route-name">${this.escapeHTML(route.name)}</p>
                            </div>
                        </div>

                        ${hasLiveData ? `
                            <div class="arrivals" aria-label="Próximos autocarros">
                                ${route.liveData.map((live, i) => live.late
                                    ? `<span class="live-countdown late">Atrasado</span>`
                                    : live.dueInMinutes === 0
                                    ? `<span class="live-countdown now">A chegar</span>`
                                    : `<span class="live-countdown${i === 0 ? ' next' : ''}">${live.waiting ? '~' : ''}${live.dueInMinutes}<span class="unit">min</span></span>`
                                ).join('')}
                            </div>
                            ${route.liveData[0].waiting ? `
                                <div class="arrivals-note arrivals-note-waiting">
                                    Autocarro à espera de partir do início da linha${route.liveData[0].departsAt !== null ? ` (sai às ${this.formatTime(route.liveData[0].departsAt)})` : ''}
                                </div>
                            ` : route.liveData[0].late ? `
                                <div class="arrivals-note arrivals-note-late"><span class="live-dot" aria-hidden="true"></span>Autocarro atrasado · ainda não passou nesta paragem</div>
                            ` : `
                                <div class="arrivals-note"><span class="live-dot" aria-hidden="true"></span>Em tempo real</div>
                            `}
                        ` : ''}

                        ${passed ? `<p class="route-passed">${this.escapeHTML(passed)}</p>` : ''}

                        ${nextJourneys.length > 0 ? `
                            <p class="schedule mb-0">
                                ${hasLiveData ? 'Horário:' : 'Próximas partidas:'}
                                ${nextJourneys.map(journey => `<span class="journey-time">${journey}</span>`).join('')}
                            </p>
                        ` : !hasLiveData && !passed ? `
                            <p class="schedule mb-0">Sem partidas agendadas.</p>
                        ` : ''}

                        <div class="d-flex gap-2 mt-3 route-actions">
                            <button type="button" class="btn btn-sm btn-outline-primary alert-btn" data-action="alert" data-key="${key}"
                                    data-route-id="${this.escapeHTML(String(route.id))}" data-stop-id="${this.escapeHTML(String(route.stop.id))}"
                                    title="Avisar-me quando o autocarro estiver perto" aria-label="Avisar-me quando o autocarro estiver perto"></button>
                            ${hasLiveData ? `
                                <button type="button" class="btn btn-sm btn-outline-secondary" data-action="map" data-key="${key}" title="Ver em directo" aria-label="Ver em directo">📡 Directo</button>
                            ` : passed ? `
                                <button type="button" class="btn btn-sm btn-outline-secondary" data-action="line-map" data-key="${key}" title="Ver no mapa" aria-label="Ver no mapa">🗺️ Mapa</button>
                            ` : ''}
                            <button type="button" class="btn btn-sm btn-outline-secondary ${tripsOpen ? 'active' : ''}" data-action="trips" data-key="${key}" aria-expanded="${tripsOpen}" title="Viagens de hoje" aria-label="Viagens de hoje">🕒 Viagens</button>
                        </div>
                        ${tripsOpen ? this.tripsHTML(route) : ''}
                    </div>
                </div>
            `;
        }).join('');

        this.currentRoutes = routes;
        document.getElementById('routesStatus').textContent = `Atualizado às ${timeStr} · a cada 20 s`;
        toolbar.style.display = '';
        routesList.innerHTML = `
            ${emptyLiveHTML}
            ${routesHTML}
            ${toggleHTML}
        `;
        this.updateAlertButtons();
    },

    /**
     * Minutes until the next bus of a card: live countdown, else the next timetable departure
     * @param {object} route - Route card with liveData and journeys
     * @returns {number} - Infinity when nothing is coming today
     */
    minutesToNext(route) {
        if (route.liveData && route.liveData.length > 0) return route.liveData[0].dueInMinutes;

        const now = new Date();
        const nowSeconds = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
        const next = (route.journeys || [])
            .filter(j => j.startTime > nowSeconds)
            .reduce((min, j) => Math.min(min, j.startTime), Infinity);
        return next === Infinity ? Infinity : (next - nowSeconds) / 60;
    },

    loadRouteSort() {
        try {
            const saved = localStorage.getItem(this.ROUTE_SORT_KEY);
            if (this.ROUTE_SORTS.includes(saved)) return saved;
        } catch (error) {
            // Storage unavailable
        }
        return 'next';
    },

    /**
     * Change the order of the line cards and remember it
     * @param {string} mode - 'next' | 'line' | 'live'
     */
    setRouteSort(mode) {
        if (!this.ROUTE_SORTS.includes(mode)) return;
        this.routeSort = mode;
        try {
            localStorage.setItem(this.ROUTE_SORT_KEY, mode);
        } catch (error) {
            // Storage unavailable: keep it for this session
        }
        this.updateSortMenu();
        if (this.currentRoutes.length > 0) this.renderRoutes(this.currentRoutes);
    },

    /**
     * Tick the chosen order and tint the icon while "Só em directo" filters the list
     */
    updateSortMenu() {
        document.querySelectorAll('#routesSortMenu [data-sort]').forEach(item => {
            const active = item.getAttribute('data-sort') === this.routeSort;
            item.classList.toggle('active', active);
            item.setAttribute('aria-current', active ? 'true' : 'false');
        });
        document.getElementById('routesSortBtn').classList.toggle('sort-filtered', this.routeSort === 'live');
    },

    /**
     * Load today's trips of a line from its side of the stop, then redraw the cards
     * @param {object} route - Route card (from loadGroupRoutes)
     * @param {boolean} force - Ignore the cache (retry)
     */
    async loadTrips(route, force = false) {
        const stop = this.currentStop;
        const request = Schedule.stopTrips(route.id, route.stop.id, force);
        this.renderRoutes(this.currentRoutes); // Show the panel (spinner or cached trips)
        try {
            await request;
        } catch (error) {
            console.error(`Error loading trips of line ${route.id}:`, error);
        }

        // Another stop was opened meanwhile, or the panel was closed
        if (stop !== this.currentStop || document.getElementById('stopDetailView').style.display === 'none') return;
        if (!this.openTrips.has(route.key)) return;
        this.renderRoutes(this.currentRoutes);
    },

    /**
     * "Viagens de hoje" panel: trips leaving this stop, with their arrival at the end of the line
     * @param {object} route - Route card
     * @returns {string} - HTML
     */
    tripsHTML(route) {
        const routeId = String(route.id);
        const stopId = String(route.stop.id);
        const cacheKey = Schedule.stopKey(routeId, stopId);
        const trips = Schedule.cachedStopTrips(routeId, stopId);

        if (!trips && !Schedule.isLoading(cacheKey) && Schedule.hasFailed(cacheKey)) {
            return Schedule.errorHTML('Não foi possível carregar as viagens.',
                `data-action="trips-retry" data-key="${this.escapeHTML(route.key)}"`);
        }
        if (!trips) {
            // Cache went stale while the panel stayed open: reload it
            if (!Schedule.isLoading(cacheKey)) setTimeout(() => this.loadTrips(route), 0);
            return Schedule.loadingHTML('A carregar viagens...');
        }
        if (trips.length === 0) return Schedule.emptyHTML('Sem viagens hoje a partir desta paragem.');

        return Schedule.groupsHTML(Schedule.stopTripGroups(trips),
            'Horário previsto de hoje: saída desta paragem → chegada ao fim da linha.');
    },

    /**
     * Show which lines of the current stop have an alert armed
     */
    updateAlertButtons() {
        if (!this.currentStop) return;

        document.querySelectorAll('#routesList .alert-btn').forEach(btn => {
            const alert = Storage.getAlert(btn.getAttribute('data-stop-id'), btn.getAttribute('data-route-id'));
            btn.classList.toggle('active', Boolean(alert));
            btn.textContent = alert ? `🔔 ${alert.minutes} min ✓` : '🔔 Avisar-me';
            const label = alert ? `Alerta ativo: ${alert.minutes} min antes` : 'Avisar-me quando o autocarro estiver perto';
            btn.title = label;
            btn.setAttribute('aria-label', label);
        });
    },

    /**
     * Get next N journeys from current time
     * @param {Array} journeys - Array of journey objects
     * @param {number} count - Number of journeys to return
     * @returns {Array} - Array of formatted time strings
     */
    getNextJourneys(journeys, count = 3) {
        if (!journeys || journeys.length === 0) return [];

        const now = new Date();
        const currentSeconds = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();

        // Get journeys with start times in the future
        const upcoming = journeys
            .filter(j => j.startTime > currentSeconds)
            .sort((a, b) => a.startTime - b.startTime)
            .slice(0, count)
            .map(j => this.formatTime(j.startTime));

        return upcoming;
    },

    /**
     * Format seconds since midnight to HH:MM
     * @param {number} seconds - Seconds since midnight
     * @returns {string} - Formatted time string
     */
    formatTime(seconds) {
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
    },

    /**
     * Show loading message
     * @param {string} elementId - Target element ID
     * @param {string} message - Loading message
     */
    showLoading(elementId, message) {
        const element = document.getElementById(elementId);
        element.innerHTML = `
            <div class="text-center py-5">
                <div class="spinner-border text-primary" role="status">
                    <span class="visually-hidden">A carregar...</span>
                </div>
                <p class="mt-3 text-muted">${message}</p>
            </div>
        `;
    },

    /**
     * Show error message
     * @param {string} elementId - Target element ID
     * @param {string} message - Error message
     */
    showError(elementId, message) {
        const element = document.getElementById(elementId);
        element.innerHTML = `
            <div class="alert alert-danger" role="alert">
                ${message}
            </div>
        `;
    },

    /**
     * Escape HTML to prevent XSS
     * @param {string} text - Text to escape
     * @returns {string} - Escaped text
     */
    escapeHTML(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    },

    /**
     * Show connection error alert
     */
    showConnectionError() {
        const alert = document.getElementById('connectionError');
        if (alert) {
            alert.style.display = 'block';
            alert.classList.add('show');
        }
    },

    /**
     * Hide connection error alert
     */
    hideConnectionError() {
        const alert = document.getElementById('connectionError');
        if (alert) {
            alert.style.display = 'none';
            alert.classList.remove('show');
        }
    }
};

// Initialize app when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    App.init();
});

// Handle online/offline events
window.addEventListener('online', () => {
    App.hideConnectionError();
    console.log('Connection restored');
});

window.addEventListener('offline', () => {
    App.showConnectionError();
    console.log('Connection lost');
});
