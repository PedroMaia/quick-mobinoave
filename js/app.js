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
    activeTab: 'map',    // Key of VIEWS (the app opens on the Mapa tab)
    tabBeforeSettings: 'stops', // Where "← Voltar" in Definições goes back to
    stopsReady: null,    // Promise for the initial stops load (used by Nearby)
    favoriteRouteFilter: null, // Lines to show when the stop was opened from a filtered favorite
    showAllRoutes: false,      // "Mostrar todas as linhas" pressed on a filtered favorite
    favoriteEditor: null,      // { stopId, onSave } while the favorite dialog is open
    openTrips: new Set(),      // Route card keys whose "Viagens de hoje" panel is open
    expandedStopId: null,      // Paragens list row whose actions are open

    // Main tabs -> view element and the module that drives it
    VIEWS: {
        stops: { el: 'stopListView' },
        nearby: { el: 'nearbyView', module: () => Nearby },
        map: { el: 'liveMapView', module: () => LiveMap },
        lines: { el: 'linesView', module: () => Lines },
        timetable: { el: 'timetableView', module: () => Timetable },
        settings: { el: 'settingsView', module: () => Settings } // Opened from the header gear, not a tab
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

        // Load stops and bus lines from API
        this.stopsReady = this.loadStops();
        await Promise.all([this.stopsReady, this.loadRoutes()]);

        // Show the start tab (Mapa)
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
        // Search input filter
        const searchInput = document.getElementById('searchInput');
        searchInput.addEventListener('input', (e) => {
            this.onSearchInput(e.target.value);
        });

        // Bus line filter
        const routeFilter = document.getElementById('routeFilter');
        routeFilter.addEventListener('change', (e) => {
            this.setRouteFilter(e.target.value || null);
        });

        // Back button
        const backButton = document.getElementById('backButton');
        backButton.addEventListener('click', () => {
            this.showStopListView();
        });

        // Route card buttons: alert and live map
        document.getElementById('routesList').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;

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

        // Paragens list rows (rendered many times: one delegated handler)
        document.getElementById('stopList').addEventListener('click', (e) => this.onStopListClick(e));

        // Header gear: Definições as its own page
        document.getElementById('settingsBtn').addEventListener('click', () => {
            const onSettings = this.activeTab === 'settings' &&
                document.getElementById('stopDetailView').style.display === 'none';
            if (onSettings) {
                this.showTab(this.tabBeforeSettings);
                return;
            }
            // From a stop page, Voltar goes back to the tab that stop was opened from
            this.tabBeforeSettings = this.activeTab === 'settings' ? 'stops' : this.activeTab;
            this.showTab('settings');
            window.scrollTo({ top: 0 });
        });
        document.getElementById('settingsBack').addEventListener('click', () => {
            this.showTab(this.tabBeforeSettings);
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
            this.showLoading('stopList', 'A carregar paragens...');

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
            this.applyFilters();

            // Hide connection error if it was showing
            this.hideConnectionError();

        } catch (error) {
            this.showConnectionError();
            this.showError('stopList', `
                <p>Não foi possível carregar as paragens.</p>
                <button class="btn btn-primary btn-sm mt-2" onclick="App.loadStops()">
                    Tentar novamente
                </button>
            `);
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
        const routeFilter = document.getElementById('routeFilter');

        try {
            this.routes = await MaveAPI.getRoutes();

            // Sort numerically by bus number
            this.routes.sort((a, b) => {
                const numA = parseInt(a.nameShort) || 0;
                const numB = parseInt(b.nameShort) || 0;
                return numA - numB || a.nameShort.localeCompare(b.nameShort, 'pt');
            });

            routeFilter.innerHTML = `
                <option value="">Todas as linhas</option>
                ${this.routes.map(route => `
                    <option value="${this.escapeHTML(route.id)}">
                        ${this.escapeHTML(route.nameShort)} – ${this.escapeHTML(route.name)}
                    </option>
                `).join('')}
            `;
            routeFilter.parentElement.style.display = '';
        } catch (error) {
            // Line filter is optional: hide it and keep the rest of the app working
            console.error('Error loading routes:', error);
            routeFilter.parentElement.style.display = 'none';
        }
    },

    /**
     * Handle search input: a bus number selects that line, anything else filters by name
     * @param {string} query - Search text
     */
    onSearchInput(query) {
        const term = query.trim().toLowerCase();

        if (term !== '') {
            // Only jump when the number is unambiguous (e.g. "10" could still become "100")
            const candidates = this.routes.filter(r => r.nameShort.toLowerCase().startsWith(term));
            if (candidates.length === 1 && candidates[0].nameShort.toLowerCase() === term) {
                document.getElementById('searchInput').value = '';
                this.setRouteFilter(candidates[0].id);
                return;
            }
        }

        this.applyFilters();
    },

    /**
     * Set (or clear) the active bus line filter
     * @param {string|null} routeId - Route ID, or null to show all stops
     */
    async setRouteFilter(routeId) {
        const requestId = ++this.routeFilterRequest;
        document.getElementById('routeFilter').value = routeId || '';

        if (routeId && !this.routeStopsCache[routeId]) {
            this.showLoading('stopList', 'A carregar paragens da linha...');
            document.getElementById('routeFilterInfo').innerHTML = '';

            try {
                this.routeStopsCache[routeId] = await MaveAPI.getRouteStops(routeId);
                this.hideConnectionError();
            } catch (error) {
                if (requestId !== this.routeFilterRequest) return;
                console.error('Error loading route stops:', error);
                this.selectedRouteId = null;
                document.getElementById('routeFilter').value = '';
                this.showError('stopList', `
                    <p>Não foi possível carregar as paragens desta linha.</p>
                    <button class="btn btn-primary btn-sm mt-2" onclick="App.setRouteFilter('${this.escapeHTML(routeId)}')">
                        Tentar novamente
                    </button>
                `);
                return;
            }
        }

        // Ignore stale responses if the user picked another line meanwhile
        if (requestId !== this.routeFilterRequest) return;

        this.selectedRouteId = routeId;
        this.applyFilters();
    },

    /**
     * Apply bus line filter and search text, then render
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

        this.renderRouteFilterInfo(stops.length);

        const query = document.getElementById('searchInput').value;
        const searchTerm = query.toLowerCase().trim();

        if (searchTerm !== '') {
            stops = stops.filter(stop => {
                return stop.name.toLowerCase().includes(searchTerm) ||
                       stop.nameShort.toLowerCase().includes(searchTerm);
            });
        }

        this.renderStops(stops);
    },

    /**
     * Render the header shown while a bus line filter is active
     * @param {number} stopCount - Number of stops on the line
     */
    renderRouteFilterInfo(stopCount) {
        const container = document.getElementById('routeFilterInfo');
        const route = this.routes.find(r => r.id === this.selectedRouteId);

        if (!route) {
            container.innerHTML = '';
            return;
        }

        container.innerHTML = `
            <div class="d-flex align-items-center justify-content-between route-filter-info">
                <div>
                    <span class="line-sign" style="background-color: #${route.color || '6c757d'}">${this.escapeHTML(route.nameShort)}</span>
                    <span class="ms-2 small">${this.escapeHTML(route.name)}</span>
                    <span class="ms-2 small text-muted">(${stopCount} paragens)</span>
                </div>
                <button class="btn btn-sm btn-outline-secondary" id="clearRouteFilterBtn" aria-label="Remover filtro de linha">✕</button>
            </div>
        `;

        document.getElementById('clearRouteFilterBtn').addEventListener('click', () => {
            this.setRouteFilter(null);
        });
    },

    /**
     * Render stops list
     * @param {Array} stops - Array of stop objects to display
     */
    renderStops(stops) {
        const stopList = document.getElementById('stopList');

        if (stops.length === 0) {
            this.expandedStopId = null;
            stopList.innerHTML = '<p class="text-muted text-center">Nenhuma paragem encontrada.</p>';
            return;
        }

        // A stop filtered out of the list loses its expansion
        if (this.expandedStopId && !stops.some(s => s.id === this.expandedStopId)) this.expandedStopId = null;

        const favoriteIds = new Set(Storage.getFavorites().map(s => s.id));

        // Same row design as the Linhas tab; actions only on the open row (clicks: setupEventListeners)
        const listHTML = stops.map(stop => this.stopRowHTML(stop, favoriteIds.has(stop.id))).join('');

        stopList.innerHTML = `
            ${this.selectedRouteId ? '' : `<p class="small text-muted mb-2">${stops.length} ${stops.length === 1 ? 'paragem' : 'paragens'}</p>`}
            <div class="list-group">${listHTML}</div>
        `;
    },

    STOP_ICON: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3" width="10" height="8" rx="1.5"/><path d="M12 11v10M9 21h6"/></svg>',

    /**
     * One row of the Paragens list
     * @param {object} stop - Stop group
     * @param {boolean} isFavorite
     * @returns {string} - HTML
     */
    stopRowHTML(stop, isFavorite) {
        const id = this.escapeHTML(String(stop.id));
        const expanded = stop.id === this.expandedStopId;
        return `
            <div class="list-group-item line-row stop-row ${expanded ? 'expanded' : ''}" data-stop-item="${id}">
                <button type="button" class="line-row-main" data-stop-row="${id}" aria-expanded="${expanded}">
                    <span class="stop-badge">${this.STOP_ICON}</span>
                    <span class="line-name">${this.escapeHTML(stop.name)}</span>
                    ${isFavorite ? '<span class="favorite-mark" title="Favorito">★</span>' : ''}
                    <span class="stop-chevron" aria-hidden="true">›</span>
                </button>
                ${expanded ? this.stopActionsHTML(stop, isFavorite) : ''}
            </div>
        `;
    },

    stopActionsHTML(stop, isFavorite) {
        const id = this.escapeHTML(String(stop.id));
        return `
            <div class="d-flex flex-wrap gap-2 mt-2 line-actions">
                <button type="button" class="btn btn-sm btn-outline-primary" data-stop-action="open" data-stop-id="${id}">🕒 Ver horários</button>
                <button type="button" class="btn btn-sm btn-outline-warning" data-stop-action="fav" data-stop-id="${id}" aria-pressed="${isFavorite}">
                    ${isFavorite ? '★ Remover dos favoritos' : '⭐ Favorito'}
                </button>
                <button type="button" class="btn btn-sm btn-outline-secondary" data-stop-action="map" data-stop-id="${id}">🗺️ Mapa</button>
            </div>
        `;
    },

    /**
     * Redraw one row of the Paragens list in place (the list can hold ~2500 rows)
     * @param {string} stopId - Stop group ID
     */
    refreshStopRow(stopId) {
        const stop = this.groupByStopId.get(stopId);
        const row = [...document.querySelectorAll('#stopList [data-stop-item]')]
            .find(el => el.getAttribute('data-stop-item') === String(stopId));
        if (!stop || !row) return;
        row.outerHTML = this.stopRowHTML(stop, Storage.isFavorite(stop.id));
    },

    /**
     * Clicks in the Paragens list: expand a row, or one of its actions
     */
    onStopListClick(e) {
        const action = e.target.closest('[data-stop-action]');
        if (action) {
            const stop = this.groupByStopId.get(action.getAttribute('data-stop-id'));
            if (!stop) return;
            const kind = action.getAttribute('data-stop-action');
            if (kind === 'open') {
                this.selectStop(stop.id);
            } else if (kind === 'fav') {
                Storage.toggleFavorite(stop);
                this.refreshStopRow(stop.id);
                this.renderFavorites();
            } else if (kind === 'map') {
                this.showTab('map');
                LiveMap.showStop(stop);
                window.scrollTo({ top: 0 });
            }
            return;
        }

        const row = e.target.closest('[data-stop-row]');
        if (!row) return;
        const stopId = row.getAttribute('data-stop-row');
        const previous = this.expandedStopId;
        this.expandedStopId = previous === stopId ? null : stopId;
        if (previous) this.refreshStopRow(previous);
        if (this.expandedStopId) this.refreshStopRow(this.expandedStopId);
    },

    /**
     * Handle stop selection
     * @param {string} stopId - Selected stop ID
     * @param {object} options - { routeIds }: only show these lines (filtered favorite)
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
    },

    /**
     * Render favorite stops
     */
    renderFavorites() {
        const favorites = Storage.getFavorites();
        const favoritesContainer = document.getElementById('favoriteStops');

        // Saved Mapa views: one tap opens the map with those lines
        const views = Storage.getMapViews();
        const viewsHTML = views.length === 0 ? '' : `
            <div class="mb-3">
                <h6 class="text-muted mb-2">Vistas do mapa</h6>
                <div class="d-flex flex-wrap gap-2">
                    ${views.map(view => `
                        <button class="btn btn-sm btn-outline-primary map-view-shortcut" data-view-id="${this.escapeHTML(view.id)}">
                            ${this.escapeHTML(view.name)}
                            ${this.favoriteLineBadges({ routeIds: view.routeIds })}
                        </button>
                    `).join('')}
                </div>
            </div>
        `;
        const wireViews = () => {
            favoritesContainer.querySelectorAll('.map-view-shortcut').forEach(btn => {
                btn.addEventListener('click', () => {
                    const view = Storage.getMapViews().find(v => v.id === btn.getAttribute('data-view-id'));
                    if (!view) return;
                    this.showTab('map');
                    LiveMap.setLineFilter(view.routeIds);
                });
            });
        };

        if (favorites.length === 0) {
            favoritesContainer.innerHTML = `
                ${viewsHTML}
                <p class="small text-muted mb-0">
                    ⭐ Toque na estrela de uma paragem para a guardar nos favoritos.
                </p>
            `;
            wireViews();
            return;
        }

        favoritesContainer.innerHTML = `
            ${viewsHTML}
            <div class="mb-3">
                <h6 class="text-muted mb-2">⭐ Favoritos</h6>
                <div class="d-flex flex-wrap gap-2">
                    ${favorites.map(fav => `
                        <button class="btn btn-sm btn-outline-primary favorite-stop-btn" data-stop-id="${this.escapeHTML(fav.id)}">
                            ${this.escapeHTML(Storage.favoriteLabel(fav))}
                            ${this.favoriteLineBadges(fav)}
                        </button>
                    `).join('')}
                </div>
            </div>
        `;

        // Add click handlers for favorite stops
        favoritesContainer.querySelectorAll('.favorite-stop-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const fav = Storage.getFavorite(btn.getAttribute('data-stop-id'));
                if (fav) this.selectStop(fav.id, { routeIds: fav.routeIds });
            });
        });
        wireViews();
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
        btn.innerHTML = isFavorite ? '★ Remover dos favoritos' : '☆ Adicionar aos favoritos';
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
        document.getElementById('stopDetailView').style.display = 'none';
        Object.entries(this.VIEWS).forEach(([name, view]) => {
            document.getElementById(view.el).style.display = name === this.activeTab ? 'block' : 'none';
        });

        document.querySelectorAll('#mainTabs [data-tab]').forEach(tab => {
            const active = tab.getAttribute('data-tab') === this.activeTab;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
        });

        // The live map polls: stop it whenever it's off screen
        if (this.activeTab !== 'map') LiveMap.hide();
        if (this.activeTab !== 'lines') RouteMap.destroy();

        const module = this.VIEWS[this.activeTab].module;
        if (module) {
            module().show();
            return;
        }

        // Refresh favorites (in case they were updated)
        this.renderFavorites();

        // Clear search text but keep the bus line filter
        document.getElementById('searchInput').value = '';

        // Keep the load error / retry button visible if stops failed to load
        if (this.stops.length > 0) {
            this.applyFilters();
        }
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
        document.getElementById('settingsBtn').classList.remove('active');
        document.getElementById('settingsBtn').setAttribute('aria-pressed', 'false');
        LiveMap.hide();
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
        // Drop the previous stop's cards so their buttons can't act on the new stop
        document.getElementById('routesList').innerHTML = '';

        // Show stop info
        const stopInfo = document.getElementById('stopInfo');
        stopInfo.innerHTML = `
            <div class="card mb-3">
                <div class="card-body">
                    <h5 class="card-title">${this.escapeHTML(this.currentStop.name)}</h5>
                    <div class="d-flex flex-wrap gap-2">
                        <button id="favoriteToggle" class="btn btn-sm btn-outline-warning favorite-toggle" aria-pressed="false"></button>
                        <button id="favoriteEdit" class="btn btn-sm btn-outline-secondary" style="display: none;">✏️ Nome e linhas</button>
                    </div>
                    <p id="favoriteInfo" class="small text-muted mb-0 mt-2"></p>
                </div>
            </div>
        `;

        this.renderFavoriteToggle();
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
     * @returns {Promise<Array>} - Routes with { stop, key, direction }
     */
    async loadGroupRoutes(group) {
        const members = group.stops || [group];
        const perSide = await Promise.all(members.map(async (member) => {
            const routes = await MaveAPI.getStopRoutes(member.id);
            return routes.map(route => ({
                ...route,
                stop: member,
                key: `${member.id}:${route.id}`,
                direction: this.mainDirection(route.journeys)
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
     * "→ Famalicão (Estação Rodoviária)" for a line at one side of a merged stop
     * Line names read "ORIGIN - DESTINATION VIA ..."; direction 0 = origin → destination
     * @param {object} route - Route from loadGroupRoutes
     * @returns {string} - Plain text ('' when the stop has a single side)
     */
    directionLabel(route) {
        if (!this.currentStop || !this.currentStop.stops || this.currentStop.stops.length < 2) return '';

        const destination = this.destinationOf(route.name, route.direction);
        if (destination) return `→ ${destination}`;
        // No destination in the line name: tell the sides apart by position (matches the map tooltips)
        const side = this.currentStop.stops.findIndex(s => s.id === route.stop.id);
        return side >= 0 ? `Lado ${side + 1}` : '';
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

        if (routes.length === 0) {
            routesList.innerHTML = `
                <div class="alert alert-warning">
                    <p class="mb-0">Sem rotas disponíveis para esta paragem.</p>
                </div>
            `;
            return;
        }

        // Sort routes by nameShort (route number), filtered bus line first
        routes.sort((a, b) => {
            if (this.selectedRouteId) {
                const selA = a.id === this.selectedRouteId;
                const selB = b.id === this.selectedRouteId;
                if (selA !== selB) return selA ? -1 : 1;
            }

            const numA = parseInt(a.nameShort) || 0;
            const numB = parseInt(b.nameShort) || 0;
            // Same line on both sides of the road: outbound first
            return numA - numB || String(a.nameShort).localeCompare(String(b.nameShort), 'pt') ||
                (a.direction ?? 2) - (b.direction ?? 2);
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
                                ${route.liveData.map((live, i) => live.dueInMinutes === 0
                                    ? `<span class="live-countdown now">A chegar</span>`
                                    : `<span class="live-countdown${i === 0 ? ' next' : ''}">${live.waiting ? '~' : ''}${live.dueInMinutes}<span class="unit">min</span></span>`
                                ).join('')}
                            </div>
                            ${route.liveData[0].waiting ? `
                                <div class="arrivals-note arrivals-note-waiting">
                                    Autocarro à espera de partir do início da linha${route.liveData[0].departsAt !== null ? ` (sai às ${this.formatTime(route.liveData[0].departsAt)})` : ''}
                                </div>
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

                        <div class="d-flex flex-wrap gap-2 mt-3 route-actions">
                            <button type="button" class="btn btn-sm btn-outline-primary alert-btn" data-action="alert" data-key="${key}"
                                    data-route-id="${this.escapeHTML(String(route.id))}" data-stop-id="${this.escapeHTML(String(route.stop.id))}"></button>
                            ${hasLiveData ? `
                                <button type="button" class="btn btn-sm btn-outline-secondary" data-action="map" data-key="${key}">Ver no mapa</button>
                            ` : passed ? `
                                <button type="button" class="btn btn-sm btn-outline-secondary" data-action="line-map" data-key="${key}">Ver no mapa</button>
                            ` : ''}
                            <button type="button" class="btn btn-sm btn-outline-secondary ${tripsOpen ? 'active' : ''}" data-action="trips" data-key="${key}" aria-expanded="${tripsOpen}">🕒 Viagens de hoje</button>
                        </div>
                        ${tripsOpen ? this.tripsHTML(route) : ''}
                    </div>
                </div>
            `;
        }).join('');

        this.currentRoutes = routes;
        routesList.innerHTML = `
            <p class="status-line">Atualizado às ${timeStr}. Atualiza a cada 20 segundos.</p>
            ${routesHTML}
            ${toggleHTML}
        `;
        this.updateAlertButtons();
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
            btn.textContent = alert ? `🔔 Alerta ativo · ${alert.minutes} min` : '🔔 Avisar-me';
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
