/**
 * MAVE Bus Tracking - "Linhas" tab: every active line, with shortcuts to its stops and live buses
 */

const Lines = {
    initialized: false,
    expandedId: null,    // Line whose actions are open

    /**
     * Called every time the tab becomes visible
     */
    show() {
        if (!this.initialized) this.init();
        this.render();
    },

    init() {
        this.initialized = true;

        document.getElementById('linesSearch').addEventListener('input', () => this.render());

        document.getElementById('linesList').addEventListener('click', (e) => {
            const action = e.target.closest('[data-line-action]');
            if (action) {
                const routeId = action.getAttribute('data-route-id');
                if (action.getAttribute('data-line-action') === 'stops') {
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
                                </div>
                            ` : ''}
                        </div>
                    `;
                }).join('')}
            </div>
        `;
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
