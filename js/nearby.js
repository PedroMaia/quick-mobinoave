/**
 * MAVE Bus Tracking - "Perto de mim" tab (stops within a radius of the user)
 */

const Nearby = {
    MAX_RADIUS: 5000,    // Must match the slider's max
    DEFAULT_RADIUS: 2000,
    PAGE_SIZE: 100,      // Rows rendered per "Mostrar mais"
    RADIUS_KEY: 'mave_nearby_radius',
    MANUAL_KEY: 'mave_nearby_manual', // Position picked on the map (fallback when GPS fails)
    REGION_CENTER: [41.40, -8.42],    // Santo Tirso / Famalicão / Guimarães
    REGION_ZOOM: 11,

    initialized: false,
    locating: false,
    locateRun: 0,        // Bumped to discard a GPS fix still in flight (manual pick wins)
    lastErrorCode: null, // Last GPS error (1 = permission denied): retried when permission changes
    picking: false,      // Waiting for a tap on the map
    pickHandler: null,   // Map click listener while picking
    position: null,      // { lat, lon, accuracy, manual? }
    radius: 2000,        // Meters
    sortedStops: [],     // [{ stop, dist }] within MAX_RADIUS, nearest first
    visibleCount: 100,
    renderTimer: null,
    needsFit: false,     // Map was rendered while hidden
    fitMode: 'nearest',  // 'nearest' after a location fix, 'radius' after moving the slider
    NEAREST_FIT_COUNT: 8, // Stops kept in view on the first (closer) zoom

    // Leaflet objects
    map: null,
    radiusCircle: null,
    accuracyCircle: null,
    userMarker: null,
    stopsLayer: null,

    /**
     * Called every time the tab becomes visible
     */
    show() {
        if (!this.initialized) {
            this.init();
            return;
        }

        // Leaflet can't measure a hidden container, so resize after showing it
        if (this.map) {
            this.map.invalidateSize();
            if (this.needsFit) this.fitToRadius();
        }
    },

    /**
     * Set up listeners and get the first location fix
     */
    init() {
        this.initialized = true;

        this.radius = this.loadRadius();
        const slider = document.getElementById('radiusSlider');
        slider.value = this.radius;
        this.renderRadiusLabel();

        slider.addEventListener('input', () => {
            this.radius = parseInt(slider.value, 10);
            this.renderRadiusLabel();

            // Debounce the heavier list/map re-render while dragging
            clearTimeout(this.renderTimer);
            this.renderTimer = setTimeout(() => {
                this.fitMode = 'radius';
                this.visibleCount = this.PAGE_SIZE;
                this.render();
                this.saveRadius();
            }, 150);
        });

        document.getElementById('relocateBtn').addEventListener('click', () => {
            this.locate(true);
        });

        document.getElementById('pickOnMapBtn').addEventListener('click', () => {
            this.pickOnMap();
        });

        // Address search while picking by hand
        document.getElementById('addressForm').addEventListener('submit', (e) => {
            e.preventDefault();
            this.searchAddress();
        });
        document.getElementById('addressResults').addEventListener('click', (e) => {
            const row = e.target.closest('[data-lat]');
            if (!row) return;
            this.useAddress(parseFloat(row.dataset.lat), parseFloat(row.dataset.lon));
        });

        // Delegated clicks: list rows and "show more"
        document.getElementById('nearbyList').addEventListener('click', (e) => {
            if (e.target.closest('#nearbyMoreBtn')) {
                this.visibleCount += this.PAGE_SIZE;
                this.renderList(this.countInRadius());
                return;
            }
            this.handleStopClick(e);
        });

        this.watchPermission();
        this.locate();
    },

    /**
     * Retry by itself once location is allowed again (e.g. after unblocking it in Android settings)
     */
    async watchPermission() {
        const retry = (state) => {
            if (state !== 'granted' && state !== 'prompt') return;
            if (this.locating || this.picking) return;
            if (this.position && !this.position.manual) return; // Already on GPS
            if (this.lastErrorCode !== 1) return;               // Only after a permission error
            this.locate(true);
        };

        try {
            const status = await navigator.permissions.query({ name: 'geolocation' });
            status.onchange = () => retry(status.state);
        } catch (error) {
            // Permissions API unavailable: the button still works
        }

        // Some Android builds don't fire onchange after a trip to the settings
        document.addEventListener('visibilitychange', async () => {
            if (document.hidden || App.activeTab !== 'nearby') return;
            retry(await Geo.permissionState());
        });
    },

    /**
     * Open the stop detail view when a [data-stop-id] element is clicked
     * @param {Event} e - Click event
     */
    handleStopClick(e) {
        const target = e.target.closest('[data-stop-id]');
        if (!target) return;
        e.preventDefault();
        App.selectStop(target.getAttribute('data-stop-id'));
    },

    /**
     * Get the user's position, compute distances and render
     * @param {boolean} fresh - Force a new GPS fix (refresh button)
     */
    async locate(fresh = false) {
        if (this.locating) return;
        this.locating = true;
        this.cancelPicking();
        const run = ++this.locateRun;
        const stale = () => run !== this.locateRun; // A manual pick took over meanwhile

        const relocateBtn = document.getElementById('relocateBtn');
        relocateBtn.disabled = true;

        // Start loading the map library in parallel; the list doesn't wait for it
        const leaflet = Geo.loadLeaflet().catch(error => {
            console.error('Error loading Leaflet:', error);
            return null;
        });

        if (!this.position) {
            document.getElementById('nearbyCount').textContent = '';
            App.showLoading('nearbyList', 'A obter a sua localização...');
        }

        try {
            let gpsError = null;
            let position;
            try {
                position = await Geo.getPosition(fresh);
            } catch (geoError) {
                if (stale()) return;
                // GPS failed: fall back to the position picked on the map earlier
                const saved = this.loadManualPosition();
                if (!saved) throw geoError;
                console.error('Location unavailable, using the position picked on the map:', geoError);
                position = saved;
                gpsError = geoError;
            }
            if (stale()) return;
            this.position = position;
            this.lastErrorCode = gpsError ? gpsError.code : null;

            await this.ensureStops();
            if (stale()) return;

            // Keep the real reason visible, so the user can fix the phone setting behind it
            this.setNotice(gpsError
                ? `⚠️ A usar a posição escolhida à mão. Motivo: ${gpsError.message}`
                : '', 'warning');
            this.computeDistances();
            this.fitMode = 'nearest';
            this.visibleCount = this.PAGE_SIZE;
            this.render();
            this.renderUpdated();

            const L = await leaflet;
            if (stale()) return;
            if (L) {
                if (!this.map) this.initMap(L, [this.position.lat, this.position.lon], 16);
                this.updateUserMarker();
                this.renderMap();
            }
        } catch (error) {
            if (stale()) return;
            console.error('Error locating nearby stops:', error);
            this.lastErrorCode = error.code || null;
            document.getElementById('nearbyCount').textContent = '';
            this.setNotice('');
            await this.showLocateError(error);
        } finally {
            if (!stale()) {
                this.locating = false;
                relocateBtn.disabled = false;
            }
        }
    },

    /**
     * Error box with a way out: ask for permission again, or pick the position by hand
     * @param {Error} error - From Geo (code 1 = permission denied)
     */
    async showLocateError(error) {
        let message = error.message;
        let retryLabel = 'Tentar novamente';

        if (error.code === 1) {
            retryLabel = '📍 Pedir permissão novamente';
            // Only dismissed (not blocked): Android shows the prompt again on the next request
            if (await Geo.permissionState() === 'prompt') {
                message = 'A localização não foi autorizada. Toque em "Pedir permissão novamente" e escolha Permitir.';
            }
        }

        App.showError('nearbyList', `
            <p>${App.escapeHTML(message)}</p>
            <button class="btn btn-primary btn-sm mt-2" onclick="Nearby.locate(true)">
                ${retryLabel}
            </button>
            <button class="btn btn-outline-primary btn-sm mt-2 ms-1" onclick="Nearby.pickOnMap()">
                🗺️ Escolher no mapa
            </button>
        `);

        // Location unavailable or too slow (e.g. Mac with Wi-Fi off): open the address search right away.
        // Deferred so locate() finishes first and the error box above stays.
        if (error.code === 2 || error.code === 3) {
            setTimeout(() => this.pickOnMap(), 0);
        }
    },

    /**
     * Stops are loaded by App.init(); retry if that load failed
     */
    async ensureStops() {
        await App.stopsReady;
        if (App.stops.length === 0) {
            await App.loadStops();
        }
        if (App.stops.length === 0) {
            throw new Error('Não foi possível carregar as paragens.');
        }
    },

    /**
     * Let the user tap their position on the map (when GPS isn't available)
     */
    async pickOnMap() {
        if (this.picking) return;
        if (this.abortLocate() && !this.position) {
            document.getElementById('nearbyList').innerHTML =
                '<p class="text-muted text-center">Escolha a sua posição no mapa.</p>';
        }
        this.picking = true;
        this.setNotice('👆 Toque no mapa onde está, ou escreva a morada.', 'hint');
        this.showAddressForm(true);

        let L;
        try {
            [L] = await Promise.all([Geo.loadLeaflet(), this.ensureStops()]);
        } catch (error) {
            console.error('Error opening the map to pick a position:', error);
            this.picking = false;
            this.setNotice('');
            this.showAddressForm(false);
            App.showError('nearbyList', `<p>${App.escapeHTML(error.message)}</p>`);
            return;
        }
        if (!this.picking) return; // Cancelled by "Atualizar localização" meanwhile

        if (!this.map) {
            const start = this.position || this.loadManualPosition();
            if (start) {
                this.initMap(L, [start.lat, start.lon], 16);
            } else {
                this.initMap(L, this.REGION_CENTER, this.REGION_ZOOM);
            }
        }

        const container = this.map.getContainer();
        container.classList.add('picking');
        this.map.invalidateSize();
        document.getElementById('addressForm').scrollIntoView({ behavior: 'smooth', block: 'start' });

        this.pickHandler = (e) => {
            this.cancelPicking();
            this.setManualPosition(e.latlng);
        };
        this.map.once('click', this.pickHandler);
    },

    /**
     * Manual pick wins: drop a GPS fix still in flight
     * @returns {boolean} - True if a locate was running
     */
    abortLocate() {
        if (!this.locating) return false;
        this.locateRun++;
        this.locating = false;
        document.getElementById('relocateBtn').disabled = false;
        return true;
    },

    /**
     * Stop waiting for a tap on the map
     */
    cancelPicking() {
        if (!this.picking) return;
        this.picking = false;
        if (this.map) {
            if (this.pickHandler) this.map.off('click', this.pickHandler);
            this.map.getContainer().classList.remove('picking');
        }
        this.pickHandler = null;
        this.setNotice('');
        this.showAddressForm(false);
    },

    /**
     * Show or hide the address search (cleared when hidden)
     * @param {boolean} visible
     */
    showAddressForm(visible) {
        const form = document.getElementById('addressForm');
        form.hidden = !visible;
        if (visible) {
            document.getElementById('addressInput').focus({ preventScroll: true });
        } else {
            document.getElementById('addressInput').value = '';
            document.getElementById('addressResults').innerHTML = '';
        }
    },

    /**
     * Look up the typed address and list the matches
     */
    async searchAddress() {
        const query = document.getElementById('addressInput').value.trim();
        const results = document.getElementById('addressResults');
        if (query.length < 3) {
            results.innerHTML = '<div class="list-group-item text-muted">Escreva pelo menos 3 letras.</div>';
            return;
        }

        results.innerHTML = '<div class="list-group-item text-muted">A procurar...</div>';
        try {
            const matches = await Geo.searchAddress(query);
            if (document.getElementById('addressForm').hidden) return; // Closed meanwhile
            results.innerHTML = matches.length === 0
                ? '<div class="list-group-item text-muted">Nenhuma morada encontrada.</div>'
                : matches.map(m => `
                    <button type="button" class="list-group-item list-group-item-action" data-lat="${m.lat}" data-lon="${m.lon}">
                        ${App.escapeHTML(m.name)}
                    </button>
                `).join('');
        } catch (error) {
            results.innerHTML = `<div class="list-group-item text-danger">${App.escapeHTML(error.message)}</div>`;
        }
    },

    /**
     * Use an address result as the position
     * @param {number} lat
     * @param {number} lon
     */
    async useAddress(lat, lon) {
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        this.abortLocate();
        this.cancelPicking();

        try {
            const [L] = await Promise.all([Geo.loadLeaflet(), this.ensureStops()]);
            if (!this.map) this.initMap(L, [lat, lon], 16);
        } catch (error) {
            console.error('Error loading the map for an address:', error);
            // The list still works without the map, as long as stops are loaded
            if (App.stopGroups.length === 0) {
                App.showError('nearbyList', `<p>${App.escapeHTML(error.message)}</p>`);
                return;
            }
        }
        this.setManualPosition({ lat, lng: lon });
    },

    /**
     * Use a position picked on the map, and remember it for next time
     * @param {object} latlng - Leaflet LatLng
     */
    setManualPosition(latlng) {
        this.position = { lat: latlng.lat, lon: latlng.lng, accuracy: 0, manual: true };
        this.saveManualPosition();

        this.computeDistances();
        this.fitMode = 'nearest';
        this.visibleCount = this.PAGE_SIZE;
        this.updateUserMarker(); // Before render: the radius circle must be on the map to be measured
        this.render();
        this.renderUpdated();
    },

    /**
     * Hint or warning line above the list ('' hides it)
     * @param {string} text
     * @param {string} kind - 'hint' or 'warning'
     */
    setNotice(text, kind = 'hint') {
        const notice = document.getElementById('nearbyNotice');
        notice.className = `nearby-notice nearby-notice-${kind} mb-2`;
        notice.textContent = text;
    },

    /**
     * Compute the distance to every stop once per location fix.
     * The slider then only needs to cut the sorted array.
     */
    computeDistances() {
        const { lat, lon } = this.position;

        // Cheap bounding-box pre-filter before the real distance
        const dLat = this.MAX_RADIUS / 111320;
        const dLon = this.MAX_RADIUS / (111320 * Math.cos(lat * Math.PI / 180));

        const result = [];
        // Merged stops: each stop once, not once per side of the road
        for (const stop of App.stopGroups) {
            const sLat = stop.position.lat;
            const sLon = stop.position.lon;
            if (Math.abs(sLat - lat) > dLat || Math.abs(sLon - lon) > dLon) continue;

            const dist = Geo.distanceMeters(lat, lon, sLat, sLon);
            if (dist <= this.MAX_RADIUS) {
                result.push({ stop, dist });
            }
        }

        result.sort((a, b) => a.dist - b.dist);
        this.sortedStops = result;
    },

    /**
     * Number of stops within the current radius (binary search on the sorted array)
     * @returns {number}
     */
    countInRadius() {
        let lo = 0;
        let hi = this.sortedStops.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (this.sortedStops[mid].dist <= this.radius) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    },

    /**
     * Render count, list and map for the current radius
     */
    render() {
        if (!this.position) return;

        const total = this.countInRadius();
        this.renderList(total);
        this.renderMap();
    },

    /**
     * "N paragens encontradas"
     */
    renderCount(total) {
        document.getElementById('nearbyCount').textContent =
            `${total} ${total === 1 ? 'paragem encontrada' : 'paragens encontradas'}`;
    },

    /**
     * Stop marker: bus-stop pin, favorites in yellow, others in teal.
     * bubblingMouseEvents off: a tap on a stop never reaches the map (pick mode, long-press)
     * @param {boolean} isFavorite
     */
    markerOptions(isFavorite) {
        return {
            icon: MapIcons.stop({ size: 'sm', favorite: isFavorite }),
            keyboard: false,
            zIndexOffset: isFavorite ? 500 : 0,
            bubblingMouseEvents: false
        };
    },

    /**
     * Render the list of nearby stops
     * @param {number} total - Stops within the radius
     */
    renderList(total) {
        const list = document.getElementById('nearbyList');
        this.renderCount(total);

        if (total === 0) {
            list.innerHTML = '<p class="text-muted text-center">Nenhuma paragem neste raio. Experimente aumentar o raio.</p>';
            return;
        }

        const favoriteIds = new Set(Storage.getFavorites().map(s => s.id));
        const shown = this.sortedStops.slice(0, Math.min(total, this.visibleCount));

        const rowsHTML = shown.map(({ stop, dist }) => `
            <a href="#" class="list-group-item list-group-item-action" data-stop-id="${App.escapeHTML(stop.id)}">
                <div class="d-flex w-100 justify-content-between align-items-center">
                    <div>
                        <h6 class="mb-0">
                            ${favoriteIds.has(stop.id) ? '<span class="favorite-mark" title="Favorito">★</span> ' : ''}${App.escapeHTML(stop.name)}
                        </h6>
                    </div>
                    <div class="text-end flex-shrink-0 ms-2">
                        <span class="distance-badge">${Geo.formatDistance(dist)}</span>
                        <small class="d-block text-muted walk-time">~${Geo.walkMinutes(dist)} min a pé</small>
                    </div>
                </div>
            </a>
        `).join('');

        const remaining = total - shown.length;
        list.innerHTML = `
            <div class="list-group">${rowsHTML}</div>
            ${remaining > 0 ? `
                <button id="nearbyMoreBtn" class="btn btn-outline-primary w-100 mt-2">
                    Mostrar mais (${remaining})
                </button>
            ` : ''}
        `;
    },

    /**
     * Create the Leaflet map (canvas renderer keeps many markers fast).
     * The position layers are added by updateUserMarker() once there is a position.
     * @param {object} L - Leaflet global
     * @param {Array<number>} center - [lat, lon]
     * @param {number} zoom
     */
    initMap(L, center, zoom) {
        const container = document.getElementById('nearbyMap');
        container.style.display = 'block';

        // Fractional zoom lets fitBounds fill the map instead of rounding down a whole level
        // Canvas keeps many markers fast; tolerance widens the tap target around each stop
        this.map = L.map(container, {
            renderer: L.canvas({ tolerance: 10 }),
            zoomSnap: 0.25
        }).setView(center, zoom);

        Geo.addTiles(this.map);

        this.radiusCircle = L.circle(center, {
            radius: this.radius,
            color: '#0d6efd',
            weight: 1.5,
            fillOpacity: 0.06,
            interactive: false
        });

        this.accuracyCircle = L.circle(center, {
            radius: 0,
            stroke: false,
            fillColor: '#0d6efd',
            fillOpacity: 0.15,
            interactive: false
        });

        this.stopsLayer = L.layerGroup().addTo(this.map);

        // Long-press (contextmenu on touch) sets the position by hand at any time
        this.map.on('contextmenu', (e) => {
            if (App.stopGroups.length === 0) return; // Stops not loaded yet
            this.abortLocate();
            this.cancelPicking();
            this.setManualPosition(e.latlng);
        });

        // Own pane + canvas above the stop signs (marker pane, 600) so they never cover the dot
        this.map.createPane('userPane');
        this.map.getPane('userPane').style.zIndex = 640;
        // Its canvas covers the whole map: let taps through to the stops below
        this.map.getPane('userPane').style.pointerEvents = 'none';

        this.userMarker = L.circleMarker(center, {
            pane: 'userPane',
            renderer: L.canvas({ pane: 'userPane' }),
            radius: 8,
            color: '#fff',
            weight: 3,
            fillColor: '#0d6efd',
            fillOpacity: 1,
            interactive: false // Taps pass through to the stops (see the pane above)
        });
    },

    /**
     * Move the "you are here" marker to the current position (adding it on the first fix)
     */
    updateUserMarker() {
        if (!this.map || !this.position) return;
        const center = [this.position.lat, this.position.lon];
        this.userMarker.setLatLng(center);
        this.accuracyCircle.setLatLng(center).setRadius(this.position.accuracy || 0);
        this.radiusCircle.setLatLng(center);

        [this.radiusCircle, this.accuracyCircle, this.userMarker].forEach(layer => {
            if (!this.map.hasLayer(layer)) layer.addTo(this.map);
        });
    },

    /**
     * Draw stops within the radius on the map
     */
    renderMap() {
        if (!this.map) return;

        const total = this.countInRadius();
        const favoriteIds = new Set(Storage.getFavorites().map(s => s.id));

        this.radiusCircle.setRadius(this.radius);
        this.stopsLayer.clearLayers();

        // Tapping a stop opens its page, like the list rows
        for (let i = 0; i < total; i++) {
            const { stop, dist } = this.sortedStops[i];

            L.marker([stop.position.lat, stop.position.lon], this.markerOptions(favoriteIds.has(stop.id)))
                .bindTooltip(`${App.escapeHTML(stop.name)} · ${Geo.formatDistance(dist)}`, { direction: 'top', offset: MapIcons.tooltipOffset('sm') })
                .on('click', () => {
                    this.cancelPicking();
                    App.selectStop(stop.id);
                })
                .addTo(this.stopsLayer);
        }

        this.fitToRadius();
    },

    /**
     * Zoom the map: close-up on the user and the nearest stops after a location fix,
     * or the whole radius circle after the slider moves
     */
    fitToRadius() {
        // A hidden container has no size; fit again when the tab is shown
        if (document.getElementById('nearbyMap').offsetWidth === 0) {
            this.needsFit = true;
            return;
        }
        this.needsFit = false;

        if (this.fitMode === 'radius') {
            this.map.fitBounds(this.radiusCircle.getBounds(), { padding: [10, 10] });
            return;
        }

        const center = [this.position.lat, this.position.lon];
        const nearest = this.sortedStops.slice(0, Math.min(this.countInRadius(), this.NEAREST_FIT_COUNT));
        if (nearest.length === 0) {
            this.map.setView(center, 16);
            return;
        }

        const bounds = L.latLngBounds([center, ...nearest.map(({ stop }) => [stop.position.lat, stop.position.lon])]);
        this.map.fitBounds(bounds, { padding: [30, 30], maxZoom: 17 });
    },

    /**
     * Update the radius badge next to the slider and the coloured part of its bar
     */
    renderRadiusLabel() {
        document.getElementById('radiusValue').textContent = Geo.formatDistance(this.radius);
        const slider = document.getElementById('radiusSlider');
        const min = Number(slider.min);
        slider.style.setProperty('--fill', (Number(slider.value) - min) / (Number(slider.max) - min));
    },

    /**
     * Show when the location was last updated
     */
    renderUpdated() {
        const time = new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
        document.getElementById('nearbyUpdated').textContent = this.position && this.position.manual
            ? `📍 Posição escolhida às ${time}`
            : `🕒 Localização às ${time}`;
    },

    /**
     * Last position picked on the map
     * @returns {object|null} - { lat, lon, accuracy, manual }
     */
    loadManualPosition() {
        try {
            const saved = JSON.parse(localStorage.getItem(this.MANUAL_KEY));
            if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lon)) {
                return { lat: saved.lat, lon: saved.lon, accuracy: 0, manual: true };
            }
        } catch (error) {
            // Storage unavailable or corrupt data
        }
        return null;
    },

    saveManualPosition() {
        try {
            localStorage.setItem(this.MANUAL_KEY, JSON.stringify({ lat: this.position.lat, lon: this.position.lon }));
        } catch (error) {
            // Storage unavailable: ignore
        }
    },

    /**
     * Last radius the user picked (per-browser convenience)
     * @returns {number}
     */
    loadRadius() {
        try {
            const saved = parseInt(localStorage.getItem(this.RADIUS_KEY), 10);
            if (saved >= 200 && saved <= this.MAX_RADIUS) return saved;
        } catch (error) {
            // Storage unavailable (private mode etc.)
        }
        return this.DEFAULT_RADIUS;
    },

    saveRadius() {
        try {
            localStorage.setItem(this.RADIUS_KEY, String(this.radius));
        } catch (error) {
            // Storage unavailable: ignore
        }
    }
};

window.Nearby = Nearby;
