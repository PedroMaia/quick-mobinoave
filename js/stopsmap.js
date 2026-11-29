/**
 * MAVE Bus Tracking - "Paragens" tab: map of every stop, floating search (stops, lines,
 * addresses, postal codes), line filter, favorite chips and a bottom card with the next arrivals
 */

const StopsMap = {
    SHEET_REFRESH_MS: 20000,
    MAX_STOP_SUGGESTIONS: 8,
    STOP_COLOR: '#198754',
    FAVORITE_COLOR: '#f5b301',

    initialized: false,
    visible: false,
    map: null,
    markersLayer: null,
    markers: new Map(),   // stopId -> circle marker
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
        this.closeSuggest();
        this.toggleFilterPanel(false);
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
            if (input.value.trim()) this.renderSuggest(input.value);
        });
        document.getElementById('stopsSearchForm').addEventListener('submit', (e) => {
            e.preventDefault();
            this.onSearchSubmit(input.value);
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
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
            if (e.target.closest('[data-chip-clear-line]')) {
                App.setRouteFilter(null);
                return;
            }
            const fav = e.target.closest('[data-chip-fav]');
            if (!fav) return;
            const favorite = Storage.getFavorite(fav.getAttribute('data-chip-fav'));
            const stop = favorite && App.groupByStopId.get(favorite.id);
            if (stop) this.openSheet(stop, { routeIds: favorite.routeIds, fly: true });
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
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        }).addTo(this.map);

        this.markersLayer = L.layerGroup().addTo(this.map);

        // Dots grow as you zoom in: the overview stays readable
        this.map.on('zoomend', () => {
            const radius = this.markerRadius();
            this.markers.forEach(marker => marker.setRadius(radius));
        });
        // Tap on an empty spot: close whatever floats over the map
        this.map.on('click', () => {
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

    markerStyle(isFavorite) {
        return {
            radius: this.markerRadius(),
            color: '#fff',
            weight: 2,
            fillColor: isFavorite ? this.FAVORITE_COLOR : this.STOP_COLOR,
            fillOpacity: 1,
            bubblingMouseEvents: false // A tap on a stop never reaches the map click
        };
    },

    /**
     * Draw the stops (all of them, or one line's after App.applyFilters)
     * @param {Array} stops - Stop groups
     */
    render(stops) {
        this.shown = stops || [];
        this.renderChips();
        this.renderFilterPanel();
        if (!this.map) return; // initMap draws them once the map exists

        const favoriteIds = new Set(Storage.getFavorites().map(s => s.id));
        this.markersLayer.clearLayers();
        this.markers = new Map();

        this.shown.forEach(stop => {
            if (!stop.position) return;
            const marker = L.circleMarker([stop.position.lat, stop.position.lon], this.markerStyle(favoriteIds.has(stop.id)))
                .bindTooltip(App.escapeHTML(stop.name), { direction: 'top', offset: [0, -6] })
                .on('click', () => this.openSheet(stop))
                .addTo(this.markersLayer);
            this.markers.set(stop.id, marker);
        });

        // A line was picked: zoom to its stops (once per line, so redraws don't move the map)
        const routeId = App.selectedRouteId;
        if (routeId && routeId !== this.fittedRouteId && this.shown.length > 0) {
            const bounds = L.latLngBounds(this.shown.filter(s => s.position).map(s => [s.position.lat, s.position.lon]));
            this.map.fitBounds(bounds, { padding: [40, 40], maxZoom: 16 });
        }
        this.fittedRouteId = routeId || null;
    },

    /**
     * Favorites changed: recolor the markers and redraw the chips
     */
    refreshFavorites() {
        const favoriteIds = new Set(Storage.getFavorites().map(s => s.id));
        this.markers.forEach((marker, stopId) => {
            marker.setStyle({ fillColor: favoriteIds.has(stopId) ? this.FAVORITE_COLOR : this.STOP_COLOR });
        });
        this.renderChips();
        if (this.sheetStop) this.renderFavButton();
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
        if (!term) {
            this.closeSuggest();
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

        const linesHTML = lines.map(route => `
            <button type="button" class="stops-suggest-row" data-suggest-line="${App.escapeHTML(String(route.id))}">
                <span class="line-sign" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>
                <span class="stops-suggest-text">${App.escapeHTML(route.name)}</span>
            </button>
        `).join('');

        const stopsHTML = stops.map(stop => `
            <button type="button" class="stops-suggest-row" data-suggest-stop="${App.escapeHTML(String(stop.id))}">
                <span class="stops-suggest-icon" aria-hidden="true">${favoriteIds.has(stop.id) ? '★' : '●'}</span>
                <span class="stops-suggest-text">
                    ${App.escapeHTML(stop.name)}
                    <small>${App.escapeHTML(stop.nameShort)}</small>
                </span>
            </button>
        `).join('');

        const addressHTML = term.length >= 3 ? `
            <button type="button" class="stops-suggest-row stops-suggest-address" data-suggest-address>
                <span class="stops-suggest-icon" aria-hidden="true">🔎</span>
                <span class="stops-suggest-text">Procurar morada ou código postal «${App.escapeHTML(query.trim())}»</span>
            </button>
        ` : '';

        const empty = !linesHTML && !stopsHTML;
        this.openSuggest(`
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
            this.pickLine(String(line.id));
            return;
        }
        this.searchAddress(query.trim());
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
        const line = e.target.closest('[data-suggest-line]');
        if (line) {
            this.pickLine(line.getAttribute('data-suggest-line'));
            return;
        }

        const stopRow = e.target.closest('[data-suggest-stop]');
        if (stopRow) {
            const stop = App.groupByStopId.get(stopRow.getAttribute('data-suggest-stop'));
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
     * Chips under the search: active line (✕ clears it) and ★ favorites
     */
    renderChips() {
        const container = document.getElementById('stopsChips');
        if (!container) return;

        const route = App.selectedRouteId && App.routes.find(r => String(r.id) === String(App.selectedRouteId));
        const lineHTML = route ? `
            <button type="button" class="stops-chip stops-chip-line" data-chip-clear-line aria-label="Remover filtro da linha ${App.escapeHTML(route.nameShort)}">
                <span class="line-sign" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>
                <span>${this.shown.length} paragens</span>
                <span aria-hidden="true">✕</span>
            </button>
        ` : '';

        const favHTML = Storage.getFavorites().map(fav => `
            <button type="button" class="stops-chip" data-chip-fav="${App.escapeHTML(String(fav.id))}">
                <span class="stops-chip-star" aria-hidden="true">★</span>${App.escapeHTML(Storage.favoriteLabel(fav))}
            </button>
        `).join('');

        container.innerHTML = lineHTML + favHTML;
        container.hidden = !lineHTML && !favHTML;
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

    async locate() {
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
                this.map.getPane('stopsUserPane').style.zIndex = 450;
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
            this.map.flyTo(latLng, Math.max(this.map.getZoom(), 16));
        } catch (error) {
            console.error('Error getting location:', error);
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
        this.closeSuggest();
        this.toggleFilterPanel(false);
        this.sheetStop = stop;
        this.sheetRouteIds = options.routeIds && options.routeIds.length > 0 ? options.routeIds.map(String) : null;

        const codes = stop.stops.map(s => `<span class="sheet-code">${App.escapeHTML(s.nameShort)}</span>`).join('');
        const { lat, lon } = stop.position;
        const sheet = document.getElementById('stopSheet');
        sheet.innerHTML = `
            <div class="sheet-head">
                <h2 class="sheet-title">${App.escapeHTML(stop.name)}</h2>
                <button type="button" class="sheet-icon-btn sheet-fav" data-sheet="fav"></button>
                <button type="button" class="sheet-icon-btn" data-sheet="close" aria-label="Fechar">✕</button>
            </div>
            ${options.note ? `<p class="sheet-note-top">${App.escapeHTML(options.note)}</p>` : ''}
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
                <a class="btn btn-primary" href="https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=walking"
                   target="_blank" rel="noopener">➤ Navegar</a>
                <button type="button" class="btn btn-outline-primary" data-sheet="details">ⓘ Detalhes</button>
            </div>
        `;
        sheet.hidden = false;
        document.getElementById('stopsLocateBtn').classList.add('above-sheet');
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
     * Fly to a point, landing it above the card on phones
     * @param {Array<number>} latLng - [lat, lon]
     * @param {number} zoom
     */
    focusOn(latLng, zoom) {
        if (!this.sheetCoversMap()) {
            this.map.flyTo(latLng, zoom);
            return;
        }
        const size = this.map.getSize();
        const point = this.map.project(latLng, zoom).add([0, size.y * 0.25]);
        this.map.flyTo(this.map.unproject(point, zoom), zoom);
    },

    /**
     * A stop tapped low on the map would end up under the card: pan it up
     * @param {Array<number>} latLng - [lat, lon]
     */
    keepAboveSheet(latLng) {
        if (!this.sheetCoversMap()) return;
        const size = this.map.getSize();
        const y = this.map.latLngToContainerPoint(latLng).y;
        if (y > size.y * 0.35) this.map.panBy([0, y - size.y * 0.25]);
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
        if (!this.highlight) {
            this.highlight = L.circleMarker(latLng, {
                radius: 13, color: '#0b5b75', weight: 3, fill: false, interactive: false
            }).addTo(this.map);
        } else {
            this.highlight.setLatLng(latLng);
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

        visible = [...visible].sort((a, b) => this.nextMinutes(a) - this.nextMinutes(b));

        container.innerHTML = visible.map(route => {
            const destination = App.destinationOf(route.name, route.direction) || App.titleCase(route.name);
            const live = route.liveData || [];

            let times;
            if (live.length > 0) {
                times = live.slice(0, 2).map(arrival => `
                    <span class="sheet-time live">
                        <span class="live-dot" aria-hidden="true"></span>${arrival.dueInMinutes === 0 ? 'A chegar' : `${arrival.waiting ? '~' : ''}${arrival.dueInMinutes} min`}
                    </span>
                `).join('');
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
