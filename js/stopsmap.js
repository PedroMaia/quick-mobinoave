/**
 * MAVE Bus Tracking - "Paragens" tab: map of every stop, floating search (stops, lines,
 * addresses, postal codes), line filter, favorite stars and a bottom card with the next arrivals.
 * The favorites section above the map is FavHome.
 */

const StopsMap = {
    SHEET_REFRESH_MS: 20000,
    MAX_STOP_SUGGESTIONS: 8,
    STOP_COLOR: '#0b5b75', // Same teal as --bus (canvas can't read CSS tokens)
    expanded: false,      // Full map; otherwise a preview below the favorites cards
    ICON_ZOOM: 15,        // From this zoom on, stops are bus-stop signs instead of dots

    initialized: false,
    visible: false,
    map: null,
    markersLayer: null,
    markers: new Map(),   // stopId -> circle marker (favorites are stars in favLayer instead)
    plainStops: [],       // Non-favorite stops drawn (dots far out, signs close up)
    iconLayer: null,      // Bus-stop sign markers (zoom >= ICON_ZOOM, stops in view only)
    iconMarkers: new Map(), // stopId -> sign marker
    iconSize: null,       // Size of the drawn signs ('sm' | 'md')
    favLayer: null,       // ★ markers of the favorite stops, above the dots
    drawnFavKey: '',      // Favorite IDs the markers were drawn with
    addMode: false,       // Search picks a stop/line to add to favorites
    initialFocusDone: false, // First view: favorites' area, else the GPS position
    userMoved: false,     // Map dragged by hand: a late GPS fix doesn't move it
    shown: [],            // Stop groups currently drawn (after the line filter)
    fittedRouteId: null,  // Line the map was last zoomed to
    highlight: null,      // Ring around the stop of the open card
    addressMarker: null,  // Pin of a searched address
    userMarker: null,     // "You are here" dot
    searchTimer: null,
    toastTimer: null,

    // Bottom card
    sheetStop: null,      // Stop group shown in the card
    sheetRouteIds: null,  // Lines of a filtered favorite (null = all)
    sheetRequest: 0,      // Guards against slow responses after another stop was opened
    sheetTimer: null,     // 1 s tick: countdown + refresh
    nextRefreshAt: 0,

    /**
     * Called every time the tab becomes visible
     */
    show() {
        this.visible = true;
        if (!this.initialized) this.init();
        else if (this.map) this.map.invalidateSize();

        this.refreshFavorites(); // A favorite may have changed on the stop page
        FavHome.show();
        if (this.sheetStop) {
            this.loadSheet();
            this.startSheetTimer();
        }
    },

    /**
     * Called when leaving the tab or opening a stop page: stop polling
     */
    hide() {
        this.visible = false;
        this.stopSheetTimer();
        this.stopAddMode();
        this.closeSuggest();
        this.toggleFilterPanel(false);
        FavHome.hide();
    },

    init() {
        this.initialized = true;

        const input = document.getElementById('stopsSearch');
        input.addEventListener('input', () => {
            clearTimeout(this.searchTimer);
            this.searchTimer = setTimeout(() => this.renderSuggest(input.value), 150);
        });
        input.addEventListener('focus', () => {
            this.toggleFilterPanel(false);
            if (input.value.trim() || this.addMode) this.renderSuggest(input.value);
        });
        document.getElementById('stopsSearchForm').addEventListener('submit', (e) => {
            e.preventDefault();
            this.onSearchSubmit(input.value);
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                this.stopAddMode();
                this.closeSuggest();
                input.blur();
            }
        });

        document.getElementById('stopsSuggest').addEventListener('click', (e) => this.onSuggestClick(e));

        document.getElementById('stopsFilterBtn').addEventListener('click', () => {
            this.closeSuggest();
            this.toggleFilterPanel();
        });
        document.getElementById('stopsFilterPanel').addEventListener('click', (e) => {
            const chip = e.target.closest('[data-filter-route]');
            if (!chip) return;
            const routeId = chip.getAttribute('data-filter-route');
            this.toggleFilterPanel(false);
            App.setRouteFilter(routeId || null);
        });

        document.getElementById('stopsChips').addEventListener('click', (e) => {
            if (e.target.closest('[data-chip-clear-line]')) App.setRouteFilter(null);
        });

        document.getElementById('stopsExpandBtn').addEventListener('click', () => {
            this.setExpanded(!this.expanded);
            if (this.expanded) this.scrollToMap();
            else window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        document.getElementById('stopsLocateBtn').addEventListener('click', () => this.locate());
        document.getElementById('stopsToast').addEventListener('click', (e) => {
            if (e.target.closest('[data-toast-close]')) this.hideToast();
        });
        document.getElementById('stopSheet').addEventListener('click', (e) => this.onSheetClick(e));

        // Timers are throttled in the background: pause and catch up when back
        document.addEventListener('visibilitychange', () => {
            if (!this.visible || !this.sheetStop) return;
            if (document.hidden) {
                this.stopSheetTimer();
            } else {
                this.loadSheet();
                this.startSheetTimer();
            }
        });

        this.renderFilterPanel();
        this.renderChips();
        this.initMap();
    },

    async initMap() {
        let L;
        try {
            L = await Geo.loadLeaflet();
        } catch (error) {
            console.error('Error loading Leaflet:', error);
            this.setStatus(error.message);
            return;
        }

        // Canvas keeps ~2500 markers fast; tolerance widens the tap target around each stop
        this.map = L.map('stopsMap', {
            renderer: L.canvas({ tolerance: 10 }),
            zoomSnap: 0.25,
            zoomControl: false
        }).setView(Nearby.REGION_CENTER, Nearby.REGION_ZOOM);

        L.control.zoom({ position: 'bottomleft' }).addTo(this.map);
        Geo.addTiles(this.map);

        this.markersLayer = L.layerGroup().addTo(this.map);
        this.iconLayer = L.layerGroup().addTo(this.map); // Bus-stop signs when zoomed in (marker pane)
        this.favLayer = L.layerGroup().addTo(this.map); // L.marker: marker pane, above the canvas dots

        // Dots grow as you zoom in; close up they become bus-stop signs
        this.map.on('zoomend', () => {
            const radius = this.markerRadius();
            this.markers.forEach(marker => marker.setRadius(radius));
            if (this.sheetStop) this.drawHighlight();
        });
        this.map.on('moveend', () => this.renderIcons());
        this.map.on('dragstart', () => { this.userMoved = true; });
        // Tap on an empty spot: close whatever floats over the map
        this.map.on('click', () => {
            this.stopAddMode();
            this.closeSuggest();
            this.toggleFilterPanel(false);
            if (this.sheetStop) this.closeSheet();
        });

        this.render(this.shown);
        if (this.sheetStop) this.drawHighlight();
    },

    // ---------- Markers ----------

    markerRadius() {
        const zoom = this.map ? this.map.getZoom() : 13;
        if (zoom < 13) return 3.5;
        if (zoom < 15) return 5.5;
        return 7;
    },

    markerStyle() {
        return {
            radius: this.markerRadius(),
            color: '#fff',
            weight: 2,
            fillColor: this.STOP_COLOR,
            fillOpacity: 1,
            bubblingMouseEvents: false // A tap on a stop never reaches the map click
        };
    },

    iconMode() {
        return !!this.map && this.map.getZoom() >= this.ICON_ZOOM;
    },

    /**
     * Zoomed in: swap the canvas dots for bus-stop signs, only for the stops in view
     * (hundreds of DOM markers would make the overview slow)
     */
    renderIcons() {
        if (!this.map || !this.iconLayer) return;

        if (!this.iconMode()) {
            if (this.iconMarkers.size > 0) {
                this.iconLayer.clearLayers();
                this.iconMarkers = new Map();
            }
            if (!this.map.hasLayer(this.markersLayer)) this.markersLayer.addTo(this.map);
            return;
        }
        if (this.map.hasLayer(this.markersLayer)) this.markersLayer.remove();

        const size = this.map.getZoom() >= 17 ? 'md' : 'sm';
        if (size !== this.iconSize) {
            this.iconLayer.clearLayers();
            this.iconMarkers = new Map();
            this.iconSize = size;
        }

        const bounds = this.map.getBounds().pad(0.25);
        const inView = new Set();
        this.plainStops.forEach(stop => {
            const latLng = [stop.position.lat, stop.position.lon];
            if (!bounds.contains(latLng)) return;
            inView.add(stop.id);
            if (this.iconMarkers.has(stop.id)) return;
            const marker = L.marker(latLng, {
                icon: MapIcons.stop({ size }),
                keyboard: false,
                bubblingMouseEvents: false
            })
                .bindTooltip(App.escapeHTML(stop.name), { direction: 'top', offset: MapIcons.tooltipOffset(size) })
                .on('click', () => this.openSheet(stop))
                .addTo(this.iconLayer);
            this.iconMarkers.set(stop.id, marker);
        });
        this.iconMarkers.forEach((marker, id) => {
            if (inView.has(id)) return;
            marker.remove();
            this.iconMarkers.delete(id);
        });
    },

    /**
     * Yellow ★ pin of a favorite stop (bigger than the dots)
     */
    favoriteIcon() {
        return L.divIcon({
            className: 'stops-fav-marker',
            html: '<span aria-hidden="true">★</span>',
            iconSize: [28, 28],
            iconAnchor: [14, 14]
        });
    },

    favoriteKey() {
        return Storage.getFavorites().map(f => f.id).sort().join('|');
    },

    /**
     * Draw the stops (all of them, or one line's after App.applyFilters)
     * @param {Array} stops - Stop groups
     */
    render(stops) {
        this.shown = stops || [];
        if (App.selectedRouteId) this.expanded = true; // A line was picked: its stops need the full map
        this.applyLayout();
        this.renderChips();
        this.renderFilterPanel();
        FavHome.update(); // Stops (and their names) may only now be loaded
        if (!this.map) return; // initMap draws them once the map exists

        const favoriteIds = new Set(Storage.getFavorites().map(s => s.id));
        this.drawnFavKey = this.favoriteKey();
        this.markersLayer.clearLayers();
        this.favLayer.clearLayers();
        this.iconLayer.clearLayers();
        this.markers = new Map();
        this.iconMarkers = new Map();
        this.plainStops = [];

        this.shown.forEach(stop => {
            if (!stop.position) return;
            const latLng = [stop.position.lat, stop.position.lon];
            if (favoriteIds.has(stop.id)) {
                L.marker(latLng, { icon: this.favoriteIcon(), keyboard: false, bubblingMouseEvents: false })
                    .bindTooltip(App.escapeHTML(stop.name), { direction: 'top', offset: [0, -14] })
                    .on('click', () => {
                        const fav = Storage.getFavorite(stop.id);
                        this.openSheet(stop, { routeIds: fav && fav.routeIds });
                    })
                    .addTo(this.favLayer);
                return;
            }
            const marker = L.circleMarker(latLng, this.markerStyle())
                .bindTooltip(App.escapeHTML(stop.name), { direction: 'top', offset: [0, -6] })
                .on('click', () => this.openSheet(stop))
                .addTo(this.markersLayer);
            this.markers.set(stop.id, marker);
            this.plainStops.push(stop);
        });
        this.renderIcons();

        // A line was picked: zoom to its stops (once per line, so redraws don't move the map)
        const routeId = App.selectedRouteId;
        if (routeId && routeId !== this.fittedRouteId && this.shown.length > 0) {
            const bounds = L.latLngBounds(this.shown.filter(s => s.position).map(s => [s.position.lat, s.position.lon]));
            this.map.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });
        }
        this.fittedRouteId = routeId || null;
        this.initialFocus();
    },

    /**
     * Once, when both the map and the stops are ready: frame the favorite stops,
     * or (no favorites) fly to the GPS position
     */
    initialFocus() {
        if (this.initialFocusDone || !this.map || App.stopGroups.length === 0) return;
        this.initialFocusDone = true;
        if (App.selectedRouteId || this.sheetStop) return; // Line fit or an open card already set the view

        const points = Storage.getFavorites()
            .map(fav => App.groupByStopId.get(fav.id))
            .filter(group => group && group.position)
            .map(group => [group.position.lat, group.position.lon]);

        if (points.length === 1) {
            this.map.setView(points[0], 16);
        } else if (points.length > 1) {
            this.map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 16 });
        } else {
            this.locate({ silent: true });
        }
    },

    /**
     * Favorites changed: swap dots and stars, redraw the favorites section
     */
    refreshFavorites() {
        this.applyLayout();
        if (this.map && this.favoriteKey() !== this.drawnFavKey) this.render(this.shown);
        if (this.sheetStop) this.renderFavButton();
        FavHome.render();
    },

    /**
     * Full map with search, or the small preview below the favorites
     * @param {boolean} expanded
     */
    setExpanded(expanded) {
        this.expanded = expanded;
        if (!expanded) {
            this.stopAddMode();
            this.closeSuggest();
            this.toggleFilterPanel(false);
            if (this.sheetStop) this.closeSheet();
            if (App.selectedRouteId) App.setRouteFilter(null);
        }
        this.applyLayout();
    },

    /**
     * Without favorites there is nothing above the map: it is always full
     */
    applyLayout() {
        const screen = document.getElementById('stopsScreen');
        const hasCards = Storage.getFavorites().length > 0 || Storage.getPinnedLines().length > 0;
        const preview = hasCards && !this.expanded;
        const btn = document.getElementById('stopsExpandBtn');
        btn.hidden = !hasCards;
        btn.textContent = preview ? 'Ver no mapa' : 'Reduzir mapa';
        if (screen.classList.contains('preview') === preview) return;
        screen.classList.toggle('preview', preview);
        if (this.map) this.map.invalidateSize();
    },

    /**
     * Search field above the favorites cards: open the full map with the keyboard up
     */
    startSearch() {
        this.setExpanded(true);
        document.getElementById('stopsSearch').focus({ preventScroll: true });
        this.scrollToMap();
    },

    /**
     * Scroll the page so the whole map is in view (from the favorites cards above it)
     */
    scrollToMap() {
        const screen = document.getElementById('stopsScreen');
        if (screen) screen.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },

    // ---------- Search ----------

    normalize(text) {
        return String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
    },

    /**
     * Suggestions while typing: lines, stops (local) and the address search row
     * @param {string} query
     */
    renderSuggest(query) {
        const term = this.normalize(query);
        const modeHTML = this.addMode ? `
            <div class="stops-suggest-mode">
                <span><span class="stops-suggest-star" aria-hidden="true">★</span> A adicionar favorita</span>
                <button type="button" class="btn btn-sm btn-link" data-suggest-cancel>Cancelar</button>
            </div>
        ` : '';
        if (!term) {
            if (this.addMode) {
                this.openSuggest(`${modeHTML}<p class="stops-suggest-empty">Escreva o nome de uma paragem ou o número de uma linha.</p>`);
            } else {
                this.closeSuggest();
            }
            return;
        }

        const lines = App.routes
            .filter(r => this.normalize(r.nameShort).startsWith(term))
            .slice(0, 3);

        const favoriteIds = new Set(Storage.getFavorites().map(s => s.id));
        const stops = App.stopGroups
            .filter(stop => this.normalize(stop.name).includes(term) ||
                stop.stops.some(s => this.normalize(s.nameShort).includes(term)))
            .sort((a, b) => (favoriteIds.has(b.id) ? 1 : 0) - (favoriteIds.has(a.id) ? 1 : 0))
            .slice(0, this.MAX_STOP_SUGGESTIONS);

        const linesHTML = lines.map(route => {
            const pinned = Storage.isLinePinned(route.id);
            return `
                <button type="button" class="stops-suggest-row" data-suggest-line="${App.escapeHTML(String(route.id))}">
                    <span class="line-sign" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>
                    <span class="stops-suggest-text">${App.escapeHTML(route.name)}</span>
                    ${this.addMode ? `<span class="stops-suggest-pin ${pinned ? 'on' : ''}" aria-label="${pinned ? 'Fixada' : 'Fixar'}">${pinned ? '★' : '☆'}</span>` : ''}
                </button>
            `;
        }).join('');

        const stopsHTML = stops.map(stop => `
            <button type="button" class="stops-suggest-row" data-suggest-stop="${App.escapeHTML(String(stop.id))}">
                <span class="stops-suggest-icon" aria-hidden="true">${favoriteIds.has(stop.id) ? '★' : '●'}</span>
                <span class="stops-suggest-text">
                    ${App.escapeHTML(stop.name)}
                    <small>${App.escapeHTML(stop.nameShort)}</small>
                </span>
            </button>
        `).join('');

        const addressHTML = term.length >= 3 && !this.addMode ? `
            <button type="button" class="stops-suggest-row stops-suggest-address" data-suggest-address>
                <span class="stops-suggest-icon" aria-hidden="true">🔎</span>
                <span class="stops-suggest-text">Procurar morada ou código postal «${App.escapeHTML(query.trim())}»</span>
            </button>
        ` : '';

        const empty = !linesHTML && !stopsHTML;
        this.openSuggest(`
            ${modeHTML}
            ${linesHTML ? `<p class="stops-suggest-head">Linhas</p>${linesHTML}` : ''}
            ${stopsHTML ? `<p class="stops-suggest-head">Paragens</p>${stopsHTML}` : ''}
            ${empty ? '<p class="stops-suggest-empty">Nenhuma paragem com esse nome.</p>' : ''}
            ${addressHTML}
        `);
    },

    /**
     * Enter: an exact line number filters by that line, anything else searches the address
     * @param {string} query
     */
    onSearchSubmit(query) {
        const term = this.normalize(query);
        if (!term) return;

        const line = App.routes.find(r => this.normalize(r.nameShort) === term);
        if (line) {
            if (this.addMode) this.addPick({ routeId: String(line.id) });
            else this.pickLine(String(line.id));
            return;
        }
        if (!this.addMode) this.searchAddress(query.trim());
    },

    async searchAddress(query) {
        if (query.length < 3) return;
        this.openSuggest('<p class="stops-suggest-empty">A procurar morada...</p>');

        try {
            const places = await Geo.searchAddress(query);
            if (document.getElementById('stopsSearch').value.trim() !== query) return; // Typed something else meanwhile
            this.openSuggest(places.length === 0
                ? '<p class="stops-suggest-empty">Nenhuma morada encontrada.</p>'
                : `<p class="stops-suggest-head">Moradas</p>${places.map(place => `
                    <button type="button" class="stops-suggest-row" data-suggest-place
                            data-lat="${place.lat}" data-lon="${place.lon}" data-name="${App.escapeHTML(place.name)}">
                        <span class="stops-suggest-icon" aria-hidden="true">📍</span>
                        <span class="stops-suggest-text">${App.escapeHTML(place.name)}</span>
                    </button>
                `).join('')}`);
        } catch (error) {
            this.openSuggest(`<p class="stops-suggest-empty">${App.escapeHTML(error.message)}</p>`);
        }
    },

    onSuggestClick(e) {
        if (e.target.closest('[data-suggest-cancel]')) {
            this.stopAddMode();
            this.clearSearch();
            return;
        }

        const line = e.target.closest('[data-suggest-line]');
        if (line) {
            if (this.addMode) this.addPick({ routeId: line.getAttribute('data-suggest-line') });
            else this.pickLine(line.getAttribute('data-suggest-line'));
            return;
        }

        const stopRow = e.target.closest('[data-suggest-stop]');
        if (stopRow) {
            const stop = App.groupByStopId.get(stopRow.getAttribute('data-suggest-stop'));
            if (this.addMode) {
                if (stop) this.addPick({ stop });
                return;
            }
            this.clearSearch();
            if (stop) this.openSheet(stop, { fly: true });
            return;
        }

        if (e.target.closest('[data-suggest-address]')) {
            this.searchAddress(document.getElementById('stopsSearch').value.trim());
            return;
        }

        const place = e.target.closest('[data-suggest-place]');
        if (place) {
            const lat = parseFloat(place.getAttribute('data-lat'));
            const lon = parseFloat(place.getAttribute('data-lon'));
            const name = place.getAttribute('data-name');
            this.clearSearch();
            this.showPlace(lat, lon, name);
        }
    },

    pickLine(routeId) {
        this.clearSearch();
        App.setRouteFilter(routeId);
    },

    /**
     * Pin an address and open the card of the nearest stop
     */
    showPlace(lat, lon, name) {
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

        let nearest = null;
        let best = Infinity;
        App.stopGroups.forEach(stop => {
            if (!stop.position) return;
            const dist = Geo.distanceMeters(lat, lon, stop.position.lat, stop.position.lon);
            if (dist < best) {
                best = dist;
                nearest = stop;
            }
        });

        if (this.map) {
            if (this.addressMarker) this.addressMarker.remove();
            this.addressMarker = L.circleMarker([lat, lon], {
                radius: 9, color: '#fff', weight: 3, fillColor: '#b3261e', fillOpacity: 1, interactive: false
            }).addTo(this.map);
            this.focusOn([lat, lon], 17);
        }

        if (nearest) {
            const shortName = String(name || '').split(',')[0];
            this.openSheet(nearest, {
                note: `Paragem mais próxima de «${shortName}» · ${Geo.formatDistance(best)}`
            });
        }
    },

    openSuggest(html) {
        const box = document.getElementById('stopsSuggest');
        box.innerHTML = html;
        box.hidden = false;
        document.getElementById('stopsSearch').setAttribute('aria-expanded', 'true');
    },

    closeSuggest() {
        const box = document.getElementById('stopsSuggest');
        if (!box) return;
        box.hidden = true;
        box.innerHTML = '';
        document.getElementById('stopsSearch').setAttribute('aria-expanded', 'false');
    },

    clearSearch() {
        const input = document.getElementById('stopsSearch');
        input.value = '';
        input.blur();
        this.closeSuggest();
    },

    // ---------- "Add a favorite" mode (from the favorites section) ----------

    SEARCH_PLACEHOLDER: 'Paragem, linha, morada ou código postal',
    ADD_PLACEHOLDER: 'Escolha uma paragem ou linha para fixar',

    /**
     * Open the search to pick a stop or a line for "Acesso rápido"
     */
    startAddMode() {
        const input = document.getElementById('stopsSearch');
        if (!input) return;
        this.setExpanded(true); // The search is hidden in the preview
        this.addMode = true;
        this.toggleFilterPanel(false);
        if (this.sheetStop) this.closeSheet();
        input.placeholder = this.ADD_PLACEHOLDER;
        input.value = '';
        input.focus({ preventScroll: true }); // Inside the tap, so phones open the keyboard
        this.scrollToMap();
        this.renderSuggest('');
    },

    stopAddMode() {
        if (!this.addMode) return;
        this.addMode = false;
        const input = document.getElementById('stopsSearch');
        input.placeholder = this.SEARCH_PLACEHOLDER;
        if (input.value.trim()) this.renderSuggest(input.value);
        else this.closeSuggest();
    },

    /**
     * A stop or line was picked in add mode
     * @param {object} pick - { stop } or { routeId }
     */
    addPick(pick) {
        let message;
        if (pick.stop) {
            if (Storage.isFavorite(pick.stop.id)) {
                message = 'Esta paragem já está nas favoritas.';
            } else {
                message = Storage.toggleFavorite(pick.stop) ? `★ ${pick.stop.name} adicionada às favoritas.` : null;
            }
        } else {
            const route = App.routes.find(r => String(r.id) === String(pick.routeId));
            const name = route ? `Linha ${route.nameShort}` : 'Linha';
            if (Storage.isLinePinned(pick.routeId)) {
                message = `${name} já está fixada.`;
            } else {
                message = Storage.toggleLinePin(pick.routeId) ? `★ ${name} fixada no acesso rápido.` : null;
            }
        }

        this.stopAddMode();
        this.clearSearch();
        this.refreshFavorites();
        if (message) this.showToast(`<span class="stops-toast-text">${App.escapeHTML(message)}</span>`, 3000);
    },

    // ---------- Line filter + chips ----------

    toggleFilterPanel(open) {
        const panel = document.getElementById('stopsFilterPanel');
        const btn = document.getElementById('stopsFilterBtn');
        if (!panel) return;
        const show = open === undefined ? panel.hidden : open;
        panel.hidden = !show;
        btn.classList.toggle('active', show || Boolean(App.selectedRouteId));
        btn.setAttribute('aria-expanded', show ? 'true' : 'false');
    },

    /**
     * Line chips in the filter panel ("Todas" + one per line)
     */
    renderFilterPanel() {
        const panel = document.getElementById('stopsFilterPanel');
        const btn = document.getElementById('stopsFilterBtn');
        if (!panel) return;

        btn.hidden = App.routes.length === 0; // Lines failed to load: no filter
        btn.classList.toggle('active', !panel.hidden || Boolean(App.selectedRouteId));

        const selected = App.selectedRouteId ? String(App.selectedRouteId) : '';
        panel.innerHTML = `
            <p class="stops-suggest-head">Filtrar por linha</p>
            <div class="stops-filter-chips">
                <button type="button" class="btn btn-sm line-chip ${selected ? '' : 'active'}" data-filter-route="" aria-pressed="${!selected}">Todas</button>
                ${App.routes.map(route => {
                    const on = String(route.id) === selected;
                    return `
                        <button type="button" class="btn btn-sm line-chip ${on ? 'active' : ''}" data-filter-route="${App.escapeHTML(String(route.id))}"
                                style="--line-color: #${App.escapeHTML(route.color || '6c757d')}" aria-pressed="${on}"
                                title="${App.escapeHTML(route.name)}">${App.escapeHTML(route.nameShort)}</button>
                    `;
                }).join('')}
            </div>
        `;
    },

    /**
     * Chip under the search while a line filter is on (✕ clears it). Favorites live above the map (FavHome).
     */
    renderChips() {
        const container = document.getElementById('stopsChips');
        if (!container) return;

        const route = App.selectedRouteId && App.routes.find(r => String(r.id) === String(App.selectedRouteId));
        container.innerHTML = route ? `
            <button type="button" class="stops-chip stops-chip-line" data-chip-clear-line aria-label="Remover filtro da linha ${App.escapeHTML(route.nameShort)}">
                <span class="line-sign" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>
                <span>${this.shown.length} paragens</span>
                <span aria-hidden="true">✕</span>
            </button>
        ` : '';
        container.hidden = !route;
    },

    // ---------- Status / toast ----------

    /**
     * Floating message over the map (null hides it)
     * @param {string|null} message - Plain text
     * @param {object} options - { loading, retry: inline JS for a "Tentar novamente" button }
     */
    setStatus(message, options = {}) {
        if (!message) {
            this.hideToast();
            return;
        }
        this.showToast(`
            ${options.loading ? '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span>' : ''}
            <span class="stops-toast-text">${App.escapeHTML(message)}</span>
            ${options.retry ? `<button type="button" class="btn btn-sm btn-primary" onclick="${options.retry}">Tentar novamente</button>` : ''}
        `, 0);
    },

    showToast(html, autoHideMs = 8000) {
        const toast = document.getElementById('stopsToast');
        if (!toast) return;
        clearTimeout(this.toastTimer);
        toast.innerHTML = `${html}<button type="button" class="stops-toast-close" data-toast-close aria-label="Fechar">✕</button>`;
        toast.hidden = false;
        if (autoHideMs) this.toastTimer = setTimeout(() => this.hideToast(), autoHideMs);
    },

    hideToast() {
        const toast = document.getElementById('stopsToast');
        if (!toast) return;
        clearTimeout(this.toastTimer);
        toast.hidden = true;
        toast.innerHTML = '';
    },

    // ---------- My location ----------

    /**
     * Show "you are here" and fly to it
     * @param {object} options - { silent: automatic first view — no error message, and no move once the user dragged the map }
     */
    async locate(options = {}) {
        const btn = document.getElementById('stopsLocateBtn');
        if (btn.disabled) return;
        btn.disabled = true;
        btn.classList.add('locating');

        try {
            const pos = await Geo.getPosition(true);
            if (!this.map) return;
            const latLng = [pos.lat, pos.lon];
            if (!this.userMarker) {
                this.map.createPane('stopsUserPane');
                this.map.getPane('stopsUserPane').style.zIndex = 640; // Above the stop signs (marker pane, 600)
                // Its canvas covers the whole map: let taps through to the stops below
                this.map.getPane('stopsUserPane').style.pointerEvents = 'none';
                this.userMarker = L.circleMarker(latLng, {
                    pane: 'stopsUserPane',
                    renderer: L.canvas({ pane: 'stopsUserPane' }),
                    radius: 8, color: '#fff', weight: 3, fillColor: '#0d6efd', fillOpacity: 1, interactive: false
                }).addTo(this.map);
            } else {
                this.userMarker.setLatLng(latLng);
            }
            if (!(options.silent && (this.userMoved || this.sheetStop))) {
                this.map.flyTo(latLng, Math.max(this.map.getZoom(), 16));
            }
        } catch (error) {
            console.error('Error getting location:', error);
            if (options.silent) return; // Stays on the region view
            this.showToast(`<span class="stops-toast-text">${App.escapeHTML(error.message)}</span>`, 12000);
        } finally {
            btn.disabled = false;
            btn.classList.remove('locating');
        }
    },

    // ---------- Bottom card ----------

    /**
     * Open the card of a stop
     * @param {object} stop - Stop group
     * @param {object} options - { routeIds (filtered favorite), fly (centre the map), note }
     */
    openSheet(stop, options = {}) {
        if (!this.expanded) {
            this.setExpanded(true); // The card doesn't fit in the preview
            this.scrollToMap();
        }
        this.closeSuggest();
        this.toggleFilterPanel(false);
        this.sheetStop = stop;
        this.sheetRouteIds = options.routeIds && options.routeIds.length > 0 ? options.routeIds.map(String) : null;

        const codes = stop.stops.map(s => `<span class="sheet-code">${App.escapeHTML(s.nameShort)}</span>`).join('');
        const { lat, lon } = stop.position;
        const me = this.userMarker && this.userMarker.getLatLng();
        if (me) {
            const dist = Geo.distanceMeters(me.lat, me.lng, lat, lon);
            options.distance = `${Geo.formatDistance(dist)} de si, ~${Geo.walkMinutes(dist)} min a pé`;
        }
        const sheet = document.getElementById('stopSheet');
        sheet.innerHTML = `
            <div class="sheet-head">
                <h2 class="sheet-title">${App.escapeHTML(stop.name)}</h2>
                <button type="button" class="sheet-icon-btn sheet-fav" data-sheet="fav"></button>
                <button type="button" class="sheet-icon-btn" data-sheet="close" aria-label="Fechar">✕</button>
            </div>
            ${options.note ? `<p class="sheet-note-top">${App.escapeHTML(options.note)}</p>` : ''}
            ${options.distance ? `<p class="sheet-note-top">${options.distance}</p>` : ''}
            <div class="sheet-codes">${codes}</div>
            <div class="sheet-section">
                <span>Chegadas</span>
                <span class="sheet-rule" aria-hidden="true"></span>
                <span class="sheet-countdown" id="sheetCountdown"><span class="live-dot" aria-hidden="true"></span><span>--</span></span>
            </div>
            <div class="sheet-body" id="sheetArrivals">
                <p class="sheet-empty"><span class="spinner-border spinner-border-sm" aria-hidden="true"></span> A carregar chegadas...</p>
            </div>
            <p class="sheet-disclaimer">ⓘ Os horários são fornecidos pela MAVE e podem ser imprecisos.</p>
            <div class="sheet-actions">
                <button type="button" class="btn btn-primary" data-sheet="details">ⓘ Detalhes</button>
            </div>
        `;
        sheet.hidden = false;
        document.getElementById('stopsLocateBtn').classList.add('above-sheet');
        this.fitSheetToScreen();
        this.renderFavButton();
        this.drawHighlight();

        if (this.map) {
            if (options.fly) {
                this.focusOn([lat, lon], Math.max(this.map.getZoom(), 17));
            } else if (!options.note) {
                this.keepAboveSheet([lat, lon]);
            }
        }

        this.loadSheet();
        this.startSheetTimer();
    },

    /**
     * On phones the card covers the lower part of the map: aim for the upper quarter instead of the centre
     */
    sheetCoversMap() {
        return window.innerWidth < 768;
    },

    /**
     * Width the side card takes on wide screens (0 on phones, where it sits at the bottom)
     */
    sheetSideWidth() {
        if (this.sheetCoversMap()) return 0;
        const sheet = document.getElementById('stopSheet');
        return sheet && !sheet.hidden ? sheet.offsetWidth + 8 : 0;
    },

    /**
     * Fly to a point, landing it above the card on phones and right of the side card on wide screens
     * @param {Array<number>} latLng - [lat, lon]
     * @param {number} zoom
     */
    focusOn(latLng, zoom) {
        const size = this.map.getSize();
        const shift = this.sheetCoversMap()
            ? [0, size.y * 0.25]
            : [-Math.min(this.sheetSideWidth(), size.x * 0.6) / 2, 0];
        const point = this.map.project(latLng, zoom).add(shift);
        this.map.flyTo(this.map.unproject(point, zoom), zoom);
    },

    /**
     * A stop tapped where the card will cover it: pan it up (phones) or to the right (wide screens)
     * @param {Array<number>} latLng - [lat, lon]
     */
    keepAboveSheet(latLng) {
        const size = this.map.getSize();
        const pt = this.map.latLngToContainerPoint(latLng);
        if (this.sheetCoversMap()) {
            if (pt.y > size.y * 0.35) this.map.panBy([0, pt.y - size.y * 0.25]);
            return;
        }
        const side = this.sheetSideWidth();
        if (side > 0 && pt.x < side + 40) {
            // Centre it in the free part of the map, right of the card
            const freeCentre = side + (size.x - side) / 2;
            this.map.panBy([pt.x - freeCentre, 0]);
        }
    },

    /**
     * Wide screens: the card starts below the search (and line chips); the map's bottom may be
     * under the tab bar (favorites push it down), so scroll it fully into view
     */
    fitSheetToScreen() {
        const screen = document.getElementById('stopsScreen');
        const top = document.querySelector('#stopsScreen .stops-top');
        if (!screen) return;
        if (top) {
            const offset = top.getBoundingClientRect().bottom - screen.getBoundingClientRect().top + 8;
            screen.style.setProperty('--sheet-top', `${Math.round(offset)}px`);
        }
        const tabBar = document.querySelector('.tab-bar');
        const visibleBottom = tabBar ? tabBar.getBoundingClientRect().top : window.innerHeight;
        const overflow = screen.getBoundingClientRect().bottom - visibleBottom;
        if (overflow > 1) window.scrollBy({ top: overflow + 8, behavior: 'smooth' });
    },

    closeSheet() {
        this.sheetStop = null;
        this.sheetRequest++;
        this.stopSheetTimer();
        const sheet = document.getElementById('stopSheet');
        sheet.hidden = true;
        sheet.innerHTML = '';
        document.getElementById('stopsLocateBtn').classList.remove('above-sheet');
        if (this.highlight) this.highlight.remove();
        this.highlight = null;
    },

    drawHighlight() {
        if (!this.map || !this.sheetStop) return;
        const latLng = [this.sheetStop.position.lat, this.sheetStop.position.lon];
        // Around the ★, around the tip of a pin, or around a dot
        const radius = Storage.isFavorite(this.sheetStop.id) ? 19 : this.iconMode() ? 9 : 13;
        if (!this.highlight) {
            this.highlight = L.circleMarker(latLng, {
                radius, color: '#0b5b75', weight: 3, fill: false, interactive: false
            }).addTo(this.map);
        } else {
            this.highlight.setLatLng(latLng).setRadius(radius);
        }
    },

    renderFavButton() {
        const btn = document.querySelector('#stopSheet [data-sheet="fav"]');
        if (!btn || !this.sheetStop) return;
        const on = Storage.isFavorite(this.sheetStop.id);
        btn.textContent = on ? '♥' : '♡';
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.setAttribute('aria-label', on ? 'Remover dos favoritos' : 'Adicionar aos favoritos');
    },

    onSheetClick(e) {
        const btn = e.target.closest('[data-sheet]');
        if (!btn || !this.sheetStop) return;
        const action = btn.getAttribute('data-sheet');

        if (action === 'close') {
            this.closeSheet();
        } else if (action === 'fav') {
            Storage.toggleFavorite(this.sheetStop);
            this.refreshFavorites();
        } else if (action === 'details') {
            App.selectStop(this.sheetStop.id, { routeIds: this.sheetRouteIds });
        } else if (action === 'retry') {
            this.loadSheet();
        }
    },

    startSheetTimer() {
        this.stopSheetTimer();
        this.sheetTimer = setInterval(() => {
            if (Date.now() >= this.nextRefreshAt) this.loadSheet();
            this.renderCountdown();
        }, 1000);
    },

    stopSheetTimer() {
        clearInterval(this.sheetTimer);
        this.sheetTimer = null;
    },

    renderCountdown() {
        const el = document.getElementById('sheetCountdown');
        if (!el || !this.nextRefreshAt) return;
        const seconds = Math.max(0, Math.ceil((this.nextRefreshAt - Date.now()) / 1000));
        el.lastElementChild.textContent = `${seconds}s`;
    },

    /**
     * Load the lines of the card's stop with their live arrivals
     */
    async loadSheet() {
        const stop = this.sheetStop;
        if (!stop) return;
        const request = ++this.sheetRequest;
        this.nextRefreshAt = Date.now() + this.SHEET_REFRESH_MS; // No new request while this one runs

        try {
            const routes = await App.loadGroupRoutes(stop);
            await App.enrichRoutesWithLiveData(routes);
            if (request !== this.sheetRequest || stop !== this.sheetStop) return;
            this.renderArrivals(routes);
            App.hideConnectionError();
        } catch (error) {
            if (request !== this.sheetRequest || stop !== this.sheetStop) return;
            console.error('Error loading stop arrivals:', error);
            document.getElementById('sheetArrivals').innerHTML = `
                <p class="sheet-empty">Não foi possível carregar as chegadas.
                    <button type="button" class="btn btn-sm btn-outline-primary ms-1" data-sheet="retry">Tentar novamente</button>
                </p>
            `;
        }
        this.nextRefreshAt = Date.now() + this.SHEET_REFRESH_MS;
        this.renderCountdown();
    },

    /**
     * Minutes until the next bus of a line card (live first, then the timetable), for sorting
     */
    nextMinutes(route) {
        if (route.liveData && route.liveData.length > 0) return route.liveData[0].dueInMinutes;
        const now = new Date();
        const nowSeconds = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
        const next = (route.journeys || []).filter(j => j.startTime > nowSeconds).sort((a, b) => a.startTime - b.startTime)[0];
        return next ? Math.round((next.startTime - nowSeconds) / 60) + 10000 : Infinity; // Scheduled after live ones
    },

    /**
     * Destination shown for a line (the whole line name when the direction is unknown)
     */
    sheetDestination(route) {
        return route.destination || App.titleCase(route.name);
    },

    /**
     * One row per line and destination: a stop has two sides of the road, and a line may serve both.
     * Buses and departures of both sides are put together, each only once.
     * @param {Array} routes - Routes from App.loadGroupRoutes with live data (not changed)
     */
    mergeSides(routes) {
        const rows = new Map();
        routes.forEach(route => {
            const key = `${route.id}|${this.sheetDestination(route)}`;
            const row = rows.get(key);
            if (!row) {
                rows.set(key, { ...route });
                return;
            }
            const buses = new Set();
            row.liveData = [...(row.liveData || []), ...(route.liveData || [])]
                .sort((a, b) => a.dueInMinutes - b.dueInMinutes)
                .filter(a => !buses.has(a.vehicleId) && buses.add(a.vehicleId));
            const times = new Set();
            row.journeys = [...(row.journeys || []), ...(route.journeys || [])]
                .filter(j => !times.has(j.startTime) && times.add(j.startTime));
        });
        return [...rows.values()];
    },

    renderArrivals(routes) {
        const container = document.getElementById('sheetArrivals');
        if (!container) return;

        // Filtered favorite: only its lines (unless none still serve the stop)
        let visible = routes;
        if (this.sheetRouteIds) {
            const wanted = new Set(this.sheetRouteIds);
            const matching = routes.filter(r => wanted.has(String(r.id)));
            if (matching.length > 0) visible = matching;
        }

        if (visible.length === 0) {
            container.innerHTML = '<p class="sheet-empty">Sem linhas nesta paragem.</p>';
            return;
        }

        visible = this.mergeSides(visible).sort((a, b) => this.nextMinutes(a) - this.nextMinutes(b));

        container.innerHTML = visible.map(route => {
            const destination = this.sheetDestination(route);
            const live = route.liveData || [];

            let times;
            if (live.length > 0) {
                times = live.slice(0, 2).map(arrival => App.liveTimeHTML(arrival, 'sheet-time')).join('');
            } else {
                const scheduled = App.getNextJourneys(route.journeys, 2);
                times = scheduled.length > 0
                    ? `<span class="sheet-time-label">Partidas</span>${scheduled.map(t => `<span class="sheet-time">${t}</span>`).join('')}`
                    : '<span class="sheet-time-label">Sem mais partidas hoje</span>';
            }

            return `
                <div class="sheet-arrival">
                    <span class="line-sign" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>
                    <div class="sheet-arrival-main">
                        <p class="sheet-dest">→ ${App.escapeHTML(destination)}</p>
                        <div class="sheet-times">${times}</div>
                    </div>
                </div>
            `;
        }).join('');
    }
};

window.StopsMap = StopsMap;
