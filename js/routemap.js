/**
 * MAVE Bus Tracking - "Percurso no mapa" in the Linhas tab: a line's path and its stops
 */

const RouteMap = {
    map: null,
    layer: null,         // Path + stop markers of the shown direction
    markers: [],         // Stop markers, same order as the list
    route: null,         // Line shown
    paths: [],           // From Schedule.routePaths
    pathIndex: 0,        // Direction shown
    request: 0,          // Guards against slow loads after closing / switching line

    /**
     * Open the card for a line (replaces any open one)
     * @param {object} route - { id, name, nameShort, color }
     * @param {boolean} force - Reload the path (retry)
     */
    async open(route, force = false) {
        this.destroy();
        const requestId = ++this.request;
        this.route = route;
        this.pathIndex = 0;

        const color = `#${route.color || '6c757d'}`;
        const card = document.getElementById('lineRouteCard');
        card.innerHTML = `
            <div class="card mb-3 line-route-card" style="--line-color: ${App.escapeHTML(color)}">
                <div class="card-body p-2">
                    <div class="d-flex justify-content-between align-items-start gap-2 mb-2 px-1">
                        <div class="d-flex align-items-center gap-2 min-w-0">
                            <span class="badge line-badge" style="background-color: ${App.escapeHTML(color)}">${App.escapeHTML(route.nameShort)}</span>
                            <div class="min-w-0">
                                <div class="line-route-title">Percurso da linha</div>
                                <small id="lineRouteStatus" class="text-muted">A carregar percurso...</small>
                            </div>
                        </div>
                        <button type="button" id="lineRouteClose" class="btn btn-sm btn-outline-secondary" aria-label="Fechar percurso">✕</button>
                    </div>
                    <div id="lineRouteDirections" class="d-flex flex-wrap gap-2 mb-2 px-1" role="group" aria-label="Sentido"></div>
                    <div id="lineRouteMap" class="line-route-map"></div>
                    <div id="lineRouteStops" class="px-1"></div>
                </div>
            </div>
        `;

        card.addEventListener('click', this.onClick);
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });

        let L, paths;
        try {
            [L, paths] = await Promise.all([Geo.loadLeaflet(), Schedule.routePaths(route, force)]);
        } catch (error) {
            if (requestId !== this.request) return;
            console.error(`Error loading route of line ${route.id}:`, error);
            this.showError(error.message === 'Não foi possível carregar o mapa.'
                ? error.message
                : 'Não foi possível carregar o percurso.');
            return;
        }
        if (requestId !== this.request) return;

        this.paths = paths;
        this.map = L.map('lineRouteMap', { preferCanvas: true, zoomSnap: 0.25 });
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        }).addTo(this.map);

        this.renderDirections();
        this.draw();
    },

    /**
     * Clicks inside the card (bound once per open; arrow keeps `this`)
     */
    onClick: (e) => {
        const self = RouteMap;
        if (e.target.closest('#lineRouteClose')) {
            self.destroy();
            return;
        }
        if (e.target.closest('[data-route-retry]')) {
            if (self.route) self.open(self.route, true);
            return;
        }
        const dir = e.target.closest('[data-path-index]');
        if (dir) {
            self.pathIndex = Number(dir.getAttribute('data-path-index'));
            self.renderDirections();
            self.draw();
            return;
        }
        const open = e.target.closest('[data-open-stop]');
        if (open) {
            e.preventDefault();
            App.selectStop(open.getAttribute('data-open-stop'));
            return;
        }
        const row = e.target.closest('[data-stop-index]');
        if (row) self.focusStop(Number(row.getAttribute('data-stop-index')));
    },

    renderDirections() {
        const box = document.getElementById('lineRouteDirections');
        if (!box) return;
        if (this.paths.length < 2) {
            box.innerHTML = '';
            box.style.display = 'none';
            return;
        }
        box.style.display = '';
        box.innerHTML = this.paths.map((path, i) => `
            <button type="button" class="btn btn-sm ${i === this.pathIndex ? 'btn-primary' : 'btn-outline-secondary'}"
                    data-path-index="${i}" aria-pressed="${i === this.pathIndex}">
                → ${App.escapeHTML(path.destination || (path.direction === 1 ? 'Sentido volta' : 'Sentido ida'))}
            </button>
        `).join('');
    },

    /**
     * Draw the shown direction: path, stop markers, stop list
     */
    draw() {
        const path = this.paths[this.pathIndex];
        if (!this.map || !path) return;

        if (this.layer) this.layer.remove();
        this.layer = L.layerGroup().addTo(this.map);
        this.markers = [];

        const color = `#${this.route.color || '6c757d'}`;
        const bounds = [];

        if (path.shape) {
            const points = Geo.decodePolyline(path.shape);
            if (points.length > 1) {
                L.polyline(points, { color, weight: 5, opacity: 0.8, interactive: false }).addTo(this.layer);
                bounds.push(...points);
            }
        }

        const last = path.stops.length - 1;
        path.stops.forEach((stop, i) => {
            const latLng = [stop.position.lat, stop.position.lon];
            const isEnd = !path.unordered && (i === 0 || i === last);
            const marker = L.circleMarker(latLng, {
                radius: isEnd ? 8 : 5,
                color: isEnd ? '#fff' : color,
                weight: isEnd ? 3 : 2,
                fillColor: isEnd ? color : '#fff',
                fillOpacity: 1
            })
                .bindTooltip(App.escapeHTML(stop.name))
                .bindPopup(`
                    <strong>${App.escapeHTML(stop.name)}</strong><br>
                    <a href="#" data-open-stop="${App.escapeHTML(stop.id)}">Ver horários →</a>
                `)
                .addTo(this.layer);
            this.markers.push(marker);
            bounds.push(latLng);
        });

        if (bounds.length > 0) this.map.fitBounds(L.latLngBounds(bounds), { padding: [24, 24], maxZoom: 16 });

        // Leaflet stops clicks inside popups from bubbling to the card: wire the link here
        this.map.off('popupopen').on('popupopen', (e) => {
            const link = e.popup.getElement() && e.popup.getElement().querySelector('[data-open-stop]');
            if (link) link.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                App.selectStop(link.getAttribute('data-open-stop'));
            });
        });

        const count = path.stops.length;
        this.setStatus(path.unordered
            ? `${count} paragens · ordem indisponível hoje (sem viagens)`
            : `${count} paragens${path.destination ? ` · → ${path.destination}` : ''}`);
        this.renderStops(path);
    },

    renderStops(path) {
        const box = document.getElementById('lineRouteStops');
        if (!box) return;
        const tag = path.unordered ? 'ul' : 'ol';
        box.innerHTML = `
            <details class="route-stops-details mt-2">
                <summary>Paragens (${path.stops.length})</summary>
                ${path.unordered ? '<p class="small text-muted mb-1">Ordem das paragens indisponível hoje (sem viagens).</p>' : ''}
                <${tag} class="route-stops">
                    ${path.stops.map((stop, i) => `
                        <li>
                            <button type="button" class="route-stop-row" data-stop-index="${i}">
                                ${path.unordered ? '' : `<span class="route-stop-num">${i + 1}</span>`}
                                <span class="route-stop-name">${App.escapeHTML(stop.name)}</span>
                            </button>
                            <a href="#" class="route-stop-open" data-open-stop="${App.escapeHTML(stop.id)}" aria-label="Abrir paragem ${App.escapeHTML(stop.name)}">›</a>
                        </li>
                    `).join('')}
                </${tag}>
            </details>
        `;
    },

    /**
     * Pan to a stop of the list and open its popup
     */
    focusStop(index) {
        const marker = this.markers[index];
        if (!marker || !this.map) return;
        this.map.setView(marker.getLatLng(), Math.max(this.map.getZoom(), 16));
        marker.openPopup();
        document.getElementById('lineRouteMap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    },

    setStatus(text) {
        const status = document.getElementById('lineRouteStatus');
        if (status) status.textContent = text;
    },

    showError(text) {
        const mapEl = document.getElementById('lineRouteMap');
        if (mapEl) mapEl.style.display = 'none';
        this.setStatus('');
        const box = document.getElementById('lineRouteStops');
        if (box) box.innerHTML = Schedule.errorHTML(text, 'data-route-retry');
    },

    /**
     * Remove the card (✕, another line, leaving the tab)
     */
    destroy() {
        this.request++;
        if (this.map) this.map.remove();
        this.map = null;
        this.layer = null;
        this.markers = [];
        this.route = null;
        this.paths = [];

        const card = document.getElementById('lineRouteCard');
        if (card) {
            card.removeEventListener('click', this.onClick);
            card.innerHTML = '';
        }
    }
};

window.RouteMap = RouteMap;
