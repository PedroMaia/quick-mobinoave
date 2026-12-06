/**
 * MAVE Bus Tracking - "Mapa" tab: live map of every bus in the network
 *
 * GET /locations returns all buses in one request, but without their line.
 * The line of each bus comes from GET /locations?routeId=<id> (one request per line),
 * which is slower, so that lookup is cached and only redone every couple of minutes
 * or when a bus we don't know yet appears.
 */

const LiveMap = {
    REFRESH_MS: 20000,
    ROUTE_LOOKUP_MAX_AGE: 2 * 60 * 1000, // Redo the bus -> line lookup after 2 min
    ROUTE_LOOKUP_MIN_GAP: 30 * 1000,     // ...or sooner for unknown buses, but not more than every 30 s
    LOOKUP_CONCURRENCY: 6,               // Parallel per-line requests
    UNKNOWN_COLOR: '6c757d',

    initialized: false,
    visible: false,
    map: null,
    markers: new Map(),       // vehicleId -> Leaflet marker (moved in place)
    vehicles: [],             // Last /locations result
    vehicleRoute: new Map(),  // vehicleId -> routeId
    lookupAt: 0,              // When vehicleRoute was last rebuilt
    lookupPromise: null,
    selected: new Set(),      // Route IDs shown (empty = all)
    timer: null,
    refreshing: false,
    fitPending: true,         // Zoom to the buses on the next draw
    updatedAt: null,
    followId: null,           // Vehicle kept centred on the map
    followPaused: false,      // User moved the map: stop centring until "Centrar"
    followInfo: null,         // Vehicle details of the followed bus (journey, next stop)
    followEnded: false,       // Followed bus left the network (trip ended)
    details: new Map(),       // vehicleId -> { data, at }: /locations/{id} for open popups
    focusStop: null,          // Stop the map was centred on from the Paragens list
    focusMarker: null,
    ON_TIME_SECONDS: 60,      // |delay| under this counts as on time

    /**
     * Called every time the tab becomes visible
     */
    show() {
        this.visible = true;
        if (!this.initialized) this.init();

        this.renderChips();
        if (this.map) this.map.invalidateSize();
        this.refresh();
        this.start();
    },

    /**
     * Called when leaving the tab: stop polling
     */
    hide() {
        this.visible = false;
        this.stop();
    },

    init() {
        this.initialized = true;

        document.getElementById('liveMapRefresh').addEventListener('click', () => this.refresh());

        document.getElementById('liveMapChips').addEventListener('click', (e) => {
            const chip = e.target.closest('[data-chip-route]');
            if (!chip) return;
            const routeId = chip.getAttribute('data-chip-route');

            if (routeId === '') {
                this.selected.clear();
            } else if (this.selected.has(routeId)) {
                this.selected.delete(routeId);
            } else {
                this.selected.add(routeId);
            }
            this.fitPending = true;
            this.renderChips();
            this.draw();
        });

        // Saved line views
        document.getElementById('liveMapViews').addEventListener('click', (e) => {
            if (e.target.closest('[data-save-view]')) {
                this.saveView();
                return;
            }
            const btn = e.target.closest('[data-view-id]');
            if (!btn) return;
            const view = Storage.getMapViews().find(v => v.id === btn.getAttribute('data-view-id'));
            if (!view) return;
            // Tapping the active view again shows every line
            this.setLineFilter(this.isCurrentView(view) ? [] : view.routeIds);
        });

        // Links and buttons inside the bus popups
        document.getElementById('liveMap').addEventListener('click', (e) => {
            const follow = e.target.closest('[data-follow]');
            if (follow) {
                e.preventDefault();
                this.follow(follow.getAttribute('data-follow'));
                return;
            }
            const link = e.target.closest('[data-line-stops]');
            if (!link) return;
            e.preventDefault();
            App.showRouteStops(link.getAttribute('data-line-stops'));
        });

        // Followed bus card
        document.getElementById('liveMapFollow').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-follow-action]');
            if (!btn) return;
            if (btn.getAttribute('data-follow-action') === 'center') this.recenter();
            else this.unfollow();
        });

        // Timers are throttled in the background: pause and catch up when back
        document.addEventListener('visibilitychange', () => {
            if (!this.visible) return;
            if (document.visibilityState === 'visible') {
                this.refresh();
                this.start();
            } else {
                this.stop();
            }
        });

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

        this.map = L.map('liveMap', { preferCanvas: true, zoomSnap: 0.25 })
            .setView(Nearby.REGION_CENTER, Nearby.REGION_ZOOM);
        if (this.focusStop) this.applyFocus(); // A stop was picked before the map loaded

        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        }).addTo(this.map);

        // Moving the map by hand stops the auto-centring on a followed bus
        this.map.on('dragstart', () => {
            if (this.followId && !this.followPaused) {
                this.followPaused = true;
                this.renderFollowCard();
            }
        });

        this.draw();
    },

    start() {
        if (!this.timer) {
            this.timer = setInterval(() => this.refresh(), this.REFRESH_MS);
        }
    },

    stop() {
        clearInterval(this.timer);
        this.timer = null;
    },

    /**
     * Show only some lines (used by the Lines tab)
     * @param {Array<string>} routeIds - Empty = all lines
     */
    setLineFilter(routeIds) {
        this.clearFocus(); // Showing lines: the map zooms to their buses, not to a stop
        this.selected = new Set((routeIds || []).map(String));
        this.fitPending = true;
        this.renderChips();
        this.draw();
    },

    /**
     * Centre the map on a stop and mark it (from the Paragens list)
     * @param {object} stop - Stop (group) with position and name
     */
    showStop(stop) {
        if (!stop || !stop.position) return;
        this.focusStop = stop;
        if (this.followId) {
            this.followId = null;
            this.followPaused = false;
            this.followInfo = null;
            this.followEnded = false;
            this.renderFollowCard();
        }
        if (this.map) this.applyFocus(); // Otherwise initMap applies it once the map exists
    },

    applyFocus() {
        const stop = this.focusStop;
        if (!stop || !this.map) return;
        if (this.focusMarker) this.focusMarker.remove();

        const latLng = [stop.position.lat, stop.position.lon];
        this.focusMarker = L.marker(latLng, {
            icon: MapIcons.stop({ color: '#dc3545', size: 'lg' }),
            keyboard: false,
            zIndexOffset: -1000 // Buses pass over the stop sign
        }).bindTooltip(App.escapeHTML(stop.name), { permanent: true, direction: 'top', offset: MapIcons.tooltipOffset('lg') })
            .addTo(this.map);

        this.map.invalidateSize();
        this.map.setView(latLng, 16);
        this.fitPending = false; // Keep the stop in view when the buses refresh
    },

    clearFocus() {
        this.focusStop = null;
        if (this.focusMarker) this.focusMarker.remove();
        this.focusMarker = null;
    },

    /**
     * Fetch bus positions (and the bus -> line lookup when needed), then redraw
     */
    async refresh() {
        if (this.refreshing) return;
        this.refreshing = true;
        const button = document.getElementById('liveMapRefresh');
        button.disabled = true;
        if (!this.updatedAt) this.setStatus('A carregar autocarros...');

        try {
            const vehicles = await MaveAPI.getLocations();
            this.vehicles = vehicles.filter(v => v.position && v.position.lat && v.position.lon);

            // Forget details of buses that left; reload the one whose popup is open
            const ids = new Set(this.vehicles.map(v => v.id));
            [...this.details.keys()].forEach(id => { if (!ids.has(id)) this.details.delete(id); });
            this.markers.forEach((marker, id) => {
                if (ids.has(id) && marker.isPopupOpen()) this.loadDetails(id, true);
            });

            if (this.followId) {
                if (this.vehicles.some(v => v.id === this.followId)) {
                    await this.loadFollowInfo();
                } else {
                    this.endFollow();
                }
            }

            const now = Date.now();
            const hasUnknown = this.vehicles.some(v => !this.vehicleRoute.has(v.id));
            if (now - this.lookupAt > this.ROUTE_LOOKUP_MAX_AGE ||
                (hasUnknown && now - this.lookupAt > this.ROUTE_LOOKUP_MIN_GAP)) {
                // Draw positions right away, then again once lines are known
                this.draw();
                await this.lookupRoutes();
            }

            this.updatedAt = new Date();
            App.hideConnectionError();
        } catch (error) {
            console.error('Error loading bus locations:', error);
            this.setStatus('Não foi possível carregar os autocarros. Tente atualizar.');
            return;
        } finally {
            this.refreshing = false;
            button.disabled = false;
        }

        this.draw();
    },

    /**
     * Rebuild vehicleId -> routeId from one request per active line
     */
    lookupRoutes() {
        if (this.lookupPromise) return this.lookupPromise;

        this.lookupPromise = (async () => {
            const routes = App.routes.slice();
            const lookup = new Map();
            let failed = 0;
            let next = 0;

            const worker = async () => {
                while (next < routes.length) {
                    const route = routes[next++];
                    try {
                        const vehicles = await MaveAPI.getLocations(route.id);
                        vehicles.forEach(v => lookup.set(v.id, String(route.id)));
                    } catch (error) {
                        failed++;
                    }
                }
            };
            await Promise.all(Array.from({ length: this.LOOKUP_CONCURRENCY }, worker));

            // Keep the old lookup for lines whose request failed
            if (failed > 0) {
                this.vehicleRoute.forEach((routeId, vehicleId) => {
                    if (!lookup.has(vehicleId)) lookup.set(vehicleId, routeId);
                });
            }
            this.vehicleRoute = lookup;
            this.lookupAt = Date.now();
        })().finally(() => {
            this.lookupPromise = null;
        });

        return this.lookupPromise;
    },

    /**
     * Route object of a vehicle, if known
     * @param {object} vehicle - From /locations
     * @returns {object|undefined}
     */
    routeOf(vehicle) {
        const routeId = this.vehicleRoute.get(vehicle.id);
        return routeId ? App.routes.find(r => String(r.id) === routeId) : undefined;
    },

    /**
     * Live bus count per line (for the Lines tab), or null if there's no recent data
     * @returns {Map<string, number>|null}
     */
    countsByRoute() {
        if (!this.updatedAt || Date.now() - this.updatedAt.getTime() > 2 * this.REFRESH_MS) return null;

        const counts = new Map();
        this.vehicles.forEach(v => {
            const routeId = this.vehicleRoute.get(v.id);
            if (routeId) counts.set(routeId, (counts.get(routeId) || 0) + 1);
        });
        return counts;
    },

    /**
     * Move, add and remove bus markers for the current data and line filter
     */
    draw() {
        if (!this.map) return;

        const seen = new Set();
        this.vehicles.forEach(vehicle => {
            const route = this.routeOf(vehicle);
            const following = vehicle.id === this.followId;
            // The followed bus stays on the map whatever the line filter
            if (!following && this.selected.size > 0 && (!route || !this.selected.has(String(route.id)))) return;
            seen.add(vehicle.id);

            const latLng = [vehicle.position.lat, vehicle.position.lon];
            const color = (route && route.color) || vehicle.color || this.UNKNOWN_COLOR;
            const label = route ? route.nameShort : '?';
            const routeId = route ? String(route.id) : '';
            const iconKey = `${routeId}|${color}|${label}`;
            let marker = this.markers.get(vehicle.id);
            let moving = false;

            if (!marker) {
                marker = L.marker(latLng)
                    .bindPopup('', { className: 'bus-popup', minWidth: 240, maxWidth: 300, autoPanPadding: [20, 20] })
                    .addTo(this.map);
                marker.on('popupopen', () => this.loadDetails(vehicle.id));
                this.markers.set(vehicle.id, marker);
            } else if (marker.drawnFrom !== this.vehicles) {
                moving = MapIcons.moveMarker(marker, latLng); // New fix: glides and turns the way it went
            } else {
                moving = !!(marker.busState && marker.busState.moving); // Redraw of the same data (filter, follow)
            }
            marker.drawnFrom = this.vehicles;

            // Only rebuild the icon when the line changed (keeps open popups steady)
            if (marker.iconKey !== iconKey) {
                marker.setIcon(MapIcons.bus3d({ routeId, lineColor: color, label, textColor: this.textOn(color) }));
                MapIcons.setHeading(marker); // The new icon starts unturned
                marker.iconKey = iconKey;
            }
            MapIcons.setState(marker, { moving, following });
            marker.setZIndexOffset(following ? 1000 : 0);

            marker.setPopupContent(this.popupHTML(vehicle, route));
        });

        this.markers.forEach((marker, vehicleId) => {
            if (!seen.has(vehicleId)) {
                if (marker.moveFrame) cancelAnimationFrame(marker.moveFrame);
                marker.remove();
                this.markers.delete(vehicleId);
            }
        });

        const followed = this.followId && this.markers.get(this.followId);
        if (followed && !this.followPaused) {
            // Pan along with the bus's glide, to where it is going
            this.map.panTo(followed.targetLatLng || followed.getLatLng(), { duration: MapIcons.MOVE_MS / 1000 });
            this.fitPending = false;
        } else if (this.fitPending && seen.size > 0) {
            const points = [...this.markers.values()].map(m => m.getLatLng());
            this.map.fitBounds(L.latLngBounds(points), { padding: [30, 30], maxZoom: 15 });
            this.fitPending = false;
        }

        this.renderStatus(seen.size);
    },

    /**
     * Load a bus's trip details (next stop, fleet number) and refresh its popup
     * @param {string} vehicleId
     * @param {boolean} force - Reload even if the cached details are recent
     */
    async loadDetails(vehicleId, force = false) {
        const cached = this.details.get(vehicleId);
        if (!force && cached && Date.now() - cached.at < this.REFRESH_MS) return;

        try {
            const data = await MaveAPI.getVehicleDetails(vehicleId);
            this.details.set(vehicleId, { data, at: Date.now() });
        } catch (error) {
            // Keep the last details; the popup still shows line and delay
            console.error(`Error loading vehicle ${vehicleId}:`, error);
            return;
        }

        const marker = this.markers.get(vehicleId);
        const vehicle = this.vehicles.find(v => v.id === vehicleId);
        if (marker && vehicle) marker.setPopupContent(this.popupHTML(vehicle, this.routeOf(vehicle)));
    },

    /**
     * Schedule deviation of a bus from /locations (delay in seconds, > 0 = late)
     * @returns {{ cls: string, text: string }|null}
     */
    delayInfo(vehicle) {
        const delay = Number(vehicle.delay);
        if (vehicle.delay === undefined || vehicle.delay === null || !Number.isFinite(delay)) {
            return vehicle.status === 'ontime' ? { cls: 'on-time', text: 'A horas' } : null;
        }
        if (Math.abs(delay) < this.ON_TIME_SECONDS) return { cls: 'on-time', text: 'A horas' };

        const total = Math.round(Math.abs(delay));
        const min = Math.floor(total / 60);
        const sec = total % 60;
        const amount = `${min} min.${sec ? ` ${sec} seg.` : ''}`;
        return delay > 0
            ? { cls: 'late', text: `${amount} atrasado` }
            : { cls: 'early', text: `${amount} adiantado` };
    },

    /**
     * Black or white text, whichever reads better on a line colour
     * @param {string} hex - "RRGGBB"
     */
    textOn(hex) {
        const n = parseInt(hex, 16);
        if (!/^[0-9a-f]{6}$/i.test(hex) || Number.isNaN(n)) return '#fff';
        const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255];
        return (0.299 * r + 0.587 * g + 0.114 * b) > 170 ? '#212529' : '#fff';
    },

    ICONS: {
        flag: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 15V1.5M3 2h8.5l-1.5 3 1.5 3H3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
        clock: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
        bus: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="1.5" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 7.5h11M5 12.5v2M11 12.5v2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="5.5" cy="10" r=".9" fill="currentColor"/><circle cx="10.5" cy="10" r=".9" fill="currentColor"/></svg>'
    },

    popupHTML(vehicle, route) {
        const esc = App.escapeHTML;
        const id = esc(String(vehicle.id));
        const color = (route && route.color) || vehicle.color || this.UNKNOWN_COLOR;
        const textColor = this.textOn(color);
        const cached = this.details.get(vehicle.id);
        const info = cached && cached.data;
        const journey = info && info.journey;

        const destination = route && journey ? App.destinationOf(route.name, journey.direction) : '';
        const title = destination || (route ? route.name : 'A identificar a linha…');

        let nextStop = 'A carregar…';
        if (journey && journey.circulations) {
            const next = journey.circulations.find(c => c.dueInMinutes !== undefined && c.stage);
            nextStop = next
                ? `${App.titleCase(next.stage.name)}${next.dueInMinutes > 0 ? ` · ${next.dueInMinutes} min` : ''}`
                : 'Fim da viagem';
        } else if (cached) {
            nextStop = '—';
        }

        const delay = this.delayInfo(vehicle);
        const fleet = info && info.fleetId ? `Veículo nº ${info.fleetId}` : 'Veículo';
        const plate = info && info.licensePlate ? ` · ${info.licensePlate}` : '';

        const followBtn = vehicle.id === this.followId
            ? '<span class="bus-popup-following">A seguir</span>'
            : `<button type="button" class="btn btn-sm btn-primary" data-follow="${id}">Seguir</button>`;
        const stopsLink = route
            ? `<a href="#" class="bus-popup-link" data-line-stops="${esc(String(route.id))}">Ver paragens →</a>`
            : '';

        return `
            <div class="bus-popup-head" style="background-color: #${esc(color)}; color: ${textColor}">
                <span class="bus-popup-line" style="background-color: ${textColor}; color: #${esc(color)}">${esc(route ? route.nameShort : '?')}</span>
                <span class="bus-popup-title">${esc(title)}</span>
            </div>
            <div class="bus-popup-body">
                <div class="bus-popup-row">${this.ICONS.flag}<span>Próxima: ${esc(nextStop)}</span></div>
                ${delay ? `<div class="bus-popup-row bus-delay-${delay.cls}">${this.ICONS.clock}<span>${esc(delay.text)}</span></div>` : ''}
                <div class="bus-popup-row">${this.ICONS.bus}<span>${esc(fleet + plate)}</span></div>
            </div>
            <div class="bus-popup-foot">
                ${stopsLink}
                ${followBtn}
            </div>
        `;
    },

    /**
     * Start following a bus: keep it centred and show its card
     * @param {string} vehicleId
     */
    async follow(vehicleId) {
        this.followId = String(vehicleId);
        this.followPaused = false;
        this.followInfo = null;
        this.followEnded = false;
        if (this.map) this.map.closePopup();

        const marker = this.markers.get(this.followId);
        if (marker && this.map) {
            this.map.setView(marker.getLatLng(), Math.max(this.map.getZoom(), 15));
        }
        this.renderFollowCard();
        this.draw();

        await this.loadFollowInfo();
    },

    unfollow() {
        this.followId = null;
        this.followPaused = false;
        this.followInfo = null;
        this.followEnded = false;
        this.renderFollowCard();
        this.draw();
    },

    /**
     * The followed bus is no longer in the network (trip ended)
     */
    endFollow() {
        this.followId = null;
        this.followInfo = null;
        this.followEnded = true;
        this.renderFollowCard();
    },

    recenter() {
        this.followPaused = false;
        const marker = this.followId && this.markers.get(this.followId);
        if (marker && this.map) this.map.setView(marker.getLatLng(), Math.max(this.map.getZoom(), 15));
        this.renderFollowCard();
    },

    /**
     * Load the followed bus's trip (destination, next stop)
     */
    async loadFollowInfo() {
        const id = this.followId;
        if (!id) return;
        try {
            const details = await MaveAPI.getVehicleDetails(id);
            if (id !== this.followId) return; // Followed another bus meanwhile
            this.followInfo = details;
        } catch (error) {
            // Keep the last info; the position still updates
            console.error('Error loading followed bus:', error);
        }
        this.renderFollowCard();
    },

    renderFollowCard() {
        const card = document.getElementById('liveMapFollow');

        if (this.followEnded) {
            card.innerHTML = `
                <div class="follow-card">
                    <div class="follow-text">Este autocarro terminou a viagem.</div>
                    <button type="button" class="btn btn-sm btn-outline-secondary" data-follow-action="stop">Fechar</button>
                </div>
            `;
            card.style.display = 'block';
            return;
        }

        if (!this.followId) {
            card.innerHTML = '';
            card.style.display = 'none';
            return;
        }

        const vehicle = this.vehicles.find(v => v.id === this.followId);
        const route = vehicle && this.routeOf(vehicle);
        const journey = this.followInfo && this.followInfo.journey;
        const color = (route && route.color) || (vehicle && vehicle.color) || this.UNKNOWN_COLOR;
        const destination = route && journey ? App.destinationOf(route.name, journey.direction) : '';

        let nextStop = 'A carregar viagem…';
        if (journey && journey.circulations) {
            const next = journey.circulations.find(c => c.dueInMinutes !== undefined && c.stage);
            nextStop = next
                ? `Próxima paragem: ${App.titleCase(next.stage.name)} · ${next.dueInMinutes === 0 ? 'a chegar' : `${next.dueInMinutes} min`}`
                : 'A chegar ao fim da viagem';
        }

        card.innerHTML = `
            <div class="follow-card" role="status">
                <span class="line-sign" style="background-color: #${App.escapeHTML(color)}">${App.escapeHTML(route ? route.nameShort : '?')}</span>
                <div class="follow-text">
                    <strong>${destination ? `→ ${App.escapeHTML(destination)}` : 'A seguir autocarro'}</strong>
                    <div class="small">${App.escapeHTML(nextStop)}</div>
                </div>
                <div class="follow-actions">
                    ${this.followPaused ? '<button type="button" class="btn btn-sm btn-primary" data-follow-action="center">Centrar</button>' : ''}
                    <button type="button" class="btn btn-sm btn-outline-secondary" data-follow-action="stop">Deixar de seguir</button>
                </div>
            </div>
        `;
        card.style.display = 'block';
    },

    /**
     * Whether a saved view matches the current line filter
     */
    isCurrentView(view) {
        return this.selected.size > 0 &&
            view.routeIds.length === this.selected.size &&
            view.routeIds.every(id => this.selected.has(String(id)));
    },

    /**
     * Ask for a name and save the picked lines as a view
     */
    saveView() {
        const routeIds = [...this.selected];
        if (routeIds.length === 0) return;

        const names = routeIds.map(id => {
            const route = App.routes.find(r => String(r.id) === id);
            return route ? route.nameShort : id;
        });
        const name = prompt('Nome da vista', `Linhas ${names.join(' + ')}`);
        if (name === null || !name.trim()) return;

        if (!Storage.saveMapView(name, routeIds)) {
            alert(Storage.getMapViews().length >= Storage.MAX_MAP_VIEWS
                ? `Limite de ${Storage.MAX_MAP_VIEWS} vistas atingido.`
                : 'Não foi possível guardar a vista neste navegador.');
            return;
        }
        this.renderViews();
    },

    /**
     * Saved views row (+ "Guardar vista" when the picked lines aren't saved yet)
     */
    renderViews() {
        const container = document.getElementById('liveMapViews');
        const views = Storage.getMapViews();
        const unsaved = this.selected.size > 0 && !views.some(v => this.isCurrentView(v));

        if (views.length === 0 && !unsaved) {
            container.innerHTML = '';
            container.style.display = 'none';
            return;
        }

        container.innerHTML = `
            ${views.map(view => {
                const active = this.isCurrentView(view);
                return `
                    <button type="button" class="btn btn-sm map-view-btn ${active ? 'active' : ''}" data-view-id="${App.escapeHTML(view.id)}" aria-pressed="${active}">
                        ★ ${App.escapeHTML(view.name)}${App.favoriteLineBadges({ routeIds: view.routeIds })}
                    </button>
                `;
            }).join('')}
            ${unsaved ? '<button type="button" class="btn btn-sm map-view-btn map-view-save" data-save-view>☆ Guardar vista</button>' : ''}
        `;
        container.style.display = '';
    },

    renderStatus(count) {
        const time = this.updatedAt
            ? this.updatedAt.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
            : '--:--:--';
        const buses = count === 0
            ? (this.selected.size > 0 ? 'Sem autocarros destas linhas agora' : 'Sem autocarros em circulação agora')
            : `${count} ${count === 1 ? 'autocarro' : 'autocarros'}`;
        this.setStatus(`${buses} • Última atualização: ${time} • atualiza a cada 20s`);
    },

    setStatus(text) {
        const status = document.getElementById('liveMapStatus');
        if (status) status.textContent = text;
    },

    /**
     * Line filter chips ("Todas" + one per active line)
     */
    renderChips() {
        this.renderViews();
        const container = document.getElementById('liveMapChips');
        const all = this.selected.size === 0;

        container.innerHTML = `
            <button type="button" class="btn btn-sm line-chip ${all ? 'active' : ''}" data-chip-route="" aria-pressed="${all}">Todas</button>
            ${App.routes.map(route => {
                const on = this.selected.has(String(route.id));
                return `
                    <button type="button" class="btn btn-sm line-chip ${on ? 'active' : ''}" data-chip-route="${App.escapeHTML(String(route.id))}"
                            style="--line-color: #${App.escapeHTML(route.color || this.UNKNOWN_COLOR)}" aria-pressed="${on}"
                            title="${App.escapeHTML(route.name)}">${App.escapeHTML(route.nameShort)}</button>
                `;
            }).join('')}
        `;
    }
};

window.LiveMap = LiveMap;
