/**
 * MAVE Bus Tracking - "Linhas" tab: every active line, with shortcuts to its stops and live buses
 */

const Lines = {
    initialized: false,
    expandedId: null,    // Line whose actions are open
    scheduleOpenId: null, // Line whose "Horário de hoje" panel is open (data in Schedule)

    /**
     * Called every time the tab becomes visible
     */
    show() {
        if (!this.initialized) this.init();
        this.render(); // An open, stale schedule reloads itself (scheduleHTML)
    },

    init() {
        this.initialized = true;

        document.getElementById('linesSearch').addEventListener('input', () => this.render());

        document.getElementById('linesList').addEventListener('click', (e) => {
            const action = e.target.closest('[data-line-action]');
            if (action) {
                const routeId = action.getAttribute('data-route-id');
                const kind = action.getAttribute('data-line-action');
                if (kind === 'schedule') {
                    this.toggleSchedule(routeId);
                } else if (kind === 'schedule-retry') {
                    this.loadJourneys(routeId, true);
                } else if (kind === 'stops') {
                    App.showRouteStops(routeId);
                } else {
                    App.showTab('map');
                    LiveMap.setLineFilter([routeId]);
                }
                return;
            }

            const row = e.target.closest('[data-line-row]');
            if (row) {
                const routeId = row.getAttribute('data-line-row');
                this.expandedId = this.expandedId === routeId ? null : routeId;
                if (this.scheduleOpenId !== this.expandedId) this.scheduleOpenId = null;
                this.render();
            }
        });
    },

    render() {
        const list = document.getElementById('linesList');

        if (App.routes.length === 0) {
            this.renderError(list);
            return;
        }

        const term = document.getElementById('linesSearch').value.trim().toLowerCase();
        const routes = term === ''
            ? App.routes
            : App.routes.filter(r => r.nameShort.toLowerCase().includes(term) || r.name.toLowerCase().includes(term));

        if (routes.length === 0) {
            list.innerHTML = '<p class="text-muted text-center">Nenhuma linha encontrada.</p>';
            return;
        }

        const counts = LiveMap.countsByRoute();

        list.innerHTML = `
            <p class="small text-muted mb-2">${routes.length} ${routes.length === 1 ? 'linha' : 'linhas'}</p>
            <div class="list-group">
                ${routes.map(route => {
                    const id = String(route.id);
                    const expanded = id === this.expandedId;
                    const live = counts ? counts.get(id) || 0 : null;
                    const liveBadge = live === null ? '' : live > 0
                        ? `<span class="badge bg-success">${live} ${live === 1 ? 'autocarro' : 'autocarros'}</span>`
                        : '<span class="badge bg-light text-muted">sem autocarros</span>';

                    return `
                        <div class="list-group-item line-row ${expanded ? 'expanded' : ''}">
                            <button type="button" class="line-row-main" data-line-row="${App.escapeHTML(id)}" aria-expanded="${expanded}">
                                <span class="badge line-badge" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>
                                <span class="line-name">${App.escapeHTML(route.name)}</span>
                                ${liveBadge}
                            </button>
                            ${expanded ? `
                                <div class="d-flex flex-wrap gap-2 mt-2 line-actions">
                                    <button type="button" class="btn btn-sm btn-outline-primary" data-line-action="stops" data-route-id="${App.escapeHTML(id)}">🚏 Paragens da linha</button>
                                    <button type="button" class="btn btn-sm btn-outline-secondary" data-line-action="map" data-route-id="${App.escapeHTML(id)}">🗺️ Autocarros no mapa</button>
                                    <button type="button" class="btn btn-sm btn-outline-secondary ${this.scheduleOpenId === id ? 'active' : ''}" data-line-action="schedule" data-route-id="${App.escapeHTML(id)}" aria-expanded="${this.scheduleOpenId === id}">🕒 Horário de hoje</button>
                                </div>
                                ${this.scheduleOpenId === id ? this.scheduleHTML(route) : ''}
                            ` : ''}
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    },

    toggleSchedule(routeId) {
        this.scheduleOpenId = this.scheduleOpenId === routeId ? null : routeId;
        this.render();
        if (this.scheduleOpenId) this.loadJourneys(routeId);
    },

    /**
     * Fetch today's trips of a line (cached for a few minutes)
     * @param {string} routeId
     * @param {boolean} force - Ignore the cache (retry)
     */
    async loadJourneys(routeId, force = false) {
        if (!force && Schedule.cachedJourneys(routeId)) return;

        const request = Schedule.journeys(routeId, force);
        this.render(); // Show the spinner
        try {
            await request;
        } catch (error) {
            console.error(`Error loading journeys of line ${routeId}:`, error);
        }
        if (this.scheduleOpenId === routeId) this.render();
    },

    /**
     * "Horário de hoje" panel: every trip of today, grouped by direction
     * @param {object} route
     * @returns {string} - HTML
     */
    scheduleHTML(route) {
        const id = String(route.id);
        const journeys = Schedule.cachedJourneys(id);

        if (!journeys && !Schedule.isLoading(id) && Schedule.hasFailed(id)) {
            return Schedule.errorHTML('Não foi possível carregar o horário.',
                `data-line-action="schedule-retry" data-route-id="${App.escapeHTML(id)}"`);
        }
        if (!journeys) {
            // Cache went stale while the panel stayed open: reload it
            if (!Schedule.isLoading(id)) setTimeout(() => this.loadJourneys(id), 0);
            return Schedule.loadingHTML('A carregar horário...');
        }
        if (journeys.length === 0) return Schedule.emptyHTML('Sem partidas hoje.');

        const directions = [...new Set(journeys.map(j => j.direction))]
            .sort((a, b) => (a ?? 2) - (b ?? 2));

        const groups = directions.map(dir => {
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

        return Schedule.groupsHTML(groups, 'Horas de partida do início da linha. Horário de hoje.');
    },

    renderError(list) {
        list.innerHTML = `
            <div class="alert alert-danger" role="alert">
                <p class="mb-0">Não foi possível carregar as linhas.</p>
                <button type="button" class="btn btn-primary btn-sm mt-2" id="linesRetry">Tentar novamente</button>
            </div>
        `;
        document.getElementById('linesRetry').addEventListener('click', async () => {
            App.showLoading('linesList', 'A carregar linhas...');
            await App.loadRoutes();
            this.render();
        });
    }
};

window.Lines = Lines;
