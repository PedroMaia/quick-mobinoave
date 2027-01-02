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
        Planner.init(); // Origin → destination pane

        document.getElementById('linesPanes').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-lines-pane]');
            if (btn) this.showPane(btn.getAttribute('data-lines-pane'));
        });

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
                } else if (kind === 'route') {
                    const route = App.routes.find(r => String(r.id) === routeId);
                    if (route) RouteMap.open(route);
                } else if (kind === 'stops') {
                    App.showRouteStops(routeId);
                } else if (kind === 'pin') {
                    Storage.toggleLinePin(routeId);
                    this.render();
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

    /**
     * "Todas as linhas" or "Origem e destino". Stays as chosen until the app is reloaded.
     * @param {string} name - 'list' | 'plan'
     */
    showPane(name) {
        document.getElementById('linesPaneList').hidden = name !== 'list';
        document.getElementById('linesPanePlan').hidden = name !== 'plan';
        document.querySelectorAll('#linesPanes [data-lines-pane]').forEach(btn => {
            const active = btn.getAttribute('data-lines-pane') === name;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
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
        const pinnedIds = new Set(Storage.getPinnedLines());

        list.innerHTML = `
            <p class="small text-muted mb-2">${routes.length} ${routes.length === 1 ? 'linha' : 'linhas'}</p>
            <div class="list-group">
                ${routes.map(route => {
                    const id = String(route.id);
                    const expanded = id === this.expandedId;
                    const pinned = pinnedIds.has(id);
                    const live = counts ? counts.get(id) || 0 : null;
                    const liveBadge = live === null ? '' : live > 0
                        ? `<span class="badge bg-success">${live} ${live === 1 ? 'autocarro' : 'autocarros'}</span>`
                        : '<span class="badge bg-light text-muted">sem autocarros</span>';

                    return `
                        <div class="list-group-item line-row ${expanded ? 'expanded' : ''}">
                            <button type="button" class="line-row-main" data-line-row="${App.escapeHTML(id)}" aria-expanded="${expanded}">
                                <span class="badge line-badge" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>
                                <span class="line-name">${pinned ? '<span class="line-pinned" aria-label="Fixada">★</span> ' : ''}${App.escapeHTML(route.name)}</span>
                                ${liveBadge}
                            </button>
                            ${expanded ? `
                                <div class="d-flex flex-wrap gap-2 mt-2 line-actions">
                                    <button type="button" class="btn btn-sm btn-outline-primary" data-line-action="stops" data-route-id="${App.escapeHTML(id)}">🚏 Paragens da linha</button>
                                    <button type="button" class="btn btn-sm btn-outline-secondary" data-line-action="route" data-route-id="${App.escapeHTML(id)}">🧭 Percurso no mapa</button>
                                    <button type="button" class="btn btn-sm btn-outline-secondary" data-line-action="map" data-route-id="${App.escapeHTML(id)}">🗺️ Autocarros no mapa</button>
                                    <button type="button" class="btn btn-sm btn-outline-secondary ${this.scheduleOpenId === id ? 'active' : ''}" data-line-action="schedule" data-route-id="${App.escapeHTML(id)}" aria-expanded="${this.scheduleOpenId === id}">🕒 Horário de hoje</button>
                                    <button type="button" class="btn btn-sm ${pinned ? 'btn-warning' : 'btn-outline-secondary'}" data-line-action="pin" data-route-id="${App.escapeHTML(id)}" aria-pressed="${pinned}">${pinned ? '★ Fixada no acesso rápido' : '☆ Fixar no acesso rápido'}</button>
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

        return Schedule.groupsHTML(Schedule.lineGroups(route, journeys),
            'Horas de partida do início da linha. Horário de hoje.');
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
