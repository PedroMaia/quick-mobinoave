/**
 * MAVE Bus Tracking - "Definições" tab: alert defaults, nearby radius, favorites, clear data
 */

const Settings = {
    RADIUS_CHOICES: [500, 1000, 1500, 2000, 3000, 5000],
    initialized: false,

    /**
     * Called every time the tab becomes visible
     */
    show() {
        if (!this.initialized) this.init();
        this.render();
    },

    init() {
        this.initialized = true;
        const view = document.getElementById('settingsView');

        view.addEventListener('change', (e) => {
            const id = e.target.id;
            if (id === 'settingsSound') {
                Alerts.saveSound(e.target.value);
            } else if (id === 'settingsMinutes') {
                Alerts.saveLastMinutes(parseInt(e.target.value, 10));
            } else if (id === 'settingsSimulate') {
                Simulator.setEnabled(e.target.checked);
            } else if (id === 'settingsRadius') {
                Nearby.radius = parseInt(e.target.value, 10);
                Nearby.saveRadius();
                // Apply now if the Nearby tab was already opened
                if (Nearby.initialized) {
                    document.getElementById('radiusSlider').value = Nearby.radius;
                    Nearby.renderRadiusLabel();
                    Nearby.fitMode = 'radius';
                    Nearby.render();
                }
            }
        });

        view.addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;

            if (btn.id === 'settingsSoundPreview') {
                // Runs in the tap, so the browser allows the sound
                Alerts.unlockAudio();
                Alerts.playSound(document.getElementById('settingsSound').value);
                return;
            }
            if (btn.id === 'settingsClearAll') {
                this.clearAll();
                return;
            }

            const viewId = btn.getAttribute('data-view-id');
            if (viewId) {
                const view = Storage.getMapViews().find(v => v.id === viewId);
                if (!view) return;
                if (btn.getAttribute('data-view-action') === 'rename') {
                    const name = prompt('Nome da vista', view.name);
                    if (name !== null && name.trim()) Storage.renameMapView(viewId, name);
                } else if (confirm(`Remover a vista "${view.name}"?`)) {
                    Storage.removeMapView(viewId);
                }
                this.renderMapViews();
                return;
            }

            const pinId = btn.getAttribute('data-pin-id');
            if (pinId) {
                Storage.toggleLinePin(pinId);
                this.renderFavorites();
                return;
            }

            const stopId = btn.getAttribute('data-fav-id');
            if (!stopId) return;
            const action = btn.getAttribute('data-fav-action');

            if (action === 'up' || action === 'down') {
                Storage.moveFavorite(stopId, action === 'up' ? -1 : 1);
                this.renderFavorites();
            } else if (action === 'edit') {
                App.openFavoriteEditor(stopId, () => this.renderFavorites());
            } else if (action === 'remove') {
                const favorite = Storage.getFavorite(stopId);
                if (favorite && confirm(`Remover "${Storage.favoriteLabel(favorite)}" dos favoritos?`)) {
                    Storage.removeFavorite(stopId);
                    this.renderFavorites();
                }
            }
        });
    },

    render() {
        const dev = document.getElementById('settingsDev');
        dev.hidden = !Simulator.available;
        document.getElementById('settingsSimulate').checked = Simulator.active();

        const sound = document.getElementById('settingsSound');
        sound.innerHTML = Object.entries(Alerts.SOUNDS)
            .map(([id, s]) => `<option value="${id}">${App.escapeHTML(s.label)}</option>`)
            .join('');
        sound.value = Alerts.loadSound();

        const minutes = document.getElementById('settingsMinutes');
        minutes.innerHTML = Alerts.MINUTE_CHOICES
            .map(min => `<option value="${min}">${min} min antes</option>`)
            .join('');
        minutes.value = String(Alerts.loadLastMinutes());

        const radius = document.getElementById('settingsRadius');
        const current = Nearby.initialized ? Nearby.radius : Nearby.loadRadius();
        const choices = this.RADIUS_CHOICES.includes(current)
            ? this.RADIUS_CHOICES
            : [...this.RADIUS_CHOICES, current].sort((a, b) => a - b);
        radius.innerHTML = choices
            .map(m => `<option value="${m}">${Geo.formatDistance(m)}</option>`)
            .join('');
        radius.value = String(current);

        this.renderFavorites();
        this.renderMapViews();
        Install.refreshSettings();
    },

    renderMapViews() {
        const container = document.getElementById('settingsMapViews');
        const views = Storage.getMapViews();

        if (views.length === 0) {
            container.innerHTML = '<p class="small text-muted mb-0">Ainda não tem vistas guardadas.</p>';
            return;
        }

        container.innerHTML = `
            <ul class="list-group">
                ${views.map(view => {
                    const id = App.escapeHTML(view.id);
                    return `
                        <li class="list-group-item d-flex align-items-center gap-2 settings-fav">
                            <div class="flex-grow-1 min-w-0">
                                <div class="fw-semibold text-truncate">${App.escapeHTML(view.name)}</div>
                                <small class="text-muted">${App.favoriteLinesText({ routeIds: view.routeIds })}</small>
                            </div>
                            <div class="btn-group btn-group-sm flex-shrink-0">
                                <button type="button" class="btn btn-outline-secondary" data-view-action="rename" data-view-id="${id}" aria-label="Mudar o nome">✏️</button>
                                <button type="button" class="btn btn-outline-danger" data-view-action="remove" data-view-id="${id}" aria-label="Remover">✕</button>
                            </div>
                        </li>
                    `;
                }).join('')}
            </ul>
        `;
    },

    /**
     * Lines pinned to "Acesso rápido" (Paragens tab)
     * @returns {string} - HTML
     */
    pinnedLinesHTML() {
        const ids = Storage.getPinnedLines();
        if (ids.length === 0) return '';

        return `
            <p class="small fw-semibold mt-3 mb-1">Linhas fixadas</p>
            <ul class="list-group">
                ${ids.map(id => {
                    const route = App.routes.find(r => String(r.id) === id);
                    const safeId = App.escapeHTML(id);
                    return `
                        <li class="list-group-item d-flex align-items-center gap-2 settings-fav">
                            ${route ? `<span class="badge" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>` : ''}
                            <div class="flex-grow-1 min-w-0 text-truncate">${App.escapeHTML(route ? route.name : `Linha ${id}`)}</div>
                            <button type="button" class="btn btn-sm btn-outline-danger flex-shrink-0" data-pin-id="${safeId}" aria-label="Remover linha fixada">✕</button>
                        </li>
                    `;
                }).join('')}
            </ul>
        `;
    },

    renderFavorites() {
        const container = document.getElementById('settingsFavorites');
        const favorites = Storage.getFavorites();

        if (favorites.length === 0) {
            container.innerHTML = `<p class="small text-muted mb-0">Ainda não tem favoritos. Toque em ☆ na página de uma paragem.</p>${this.pinnedLinesHTML()}`;
            return;
        }

        container.innerHTML = `
            <ul class="list-group">
                ${favorites.map((fav, i) => {
                    const id = App.escapeHTML(fav.id);
                    const label = Storage.favoriteLabel(fav);
                    return `
                        <li class="list-group-item d-flex align-items-center gap-2 settings-fav">
                            <div class="flex-grow-1 min-w-0">
                                <div class="fw-semibold text-truncate">${App.escapeHTML(label)}</div>
                                <small class="text-muted">
                                    ${label !== fav.name ? `${App.escapeHTML(fav.name)} · ` : ''}${App.favoriteLinesText(fav)}${fav.commute ? ` · Percurso diário (${fav.commute === 'out' ? 'ida' : 'volta'})` : ''}
                                </small>
                            </div>
                            <div class="btn-group btn-group-sm flex-shrink-0">
                                <button type="button" class="btn btn-outline-secondary" data-fav-action="up" data-fav-id="${id}" ${i === 0 ? 'disabled' : ''} aria-label="Subir">↑</button>
                                <button type="button" class="btn btn-outline-secondary" data-fav-action="down" data-fav-id="${id}" ${i === favorites.length - 1 ? 'disabled' : ''} aria-label="Descer">↓</button>
                                <button type="button" class="btn btn-outline-secondary" data-fav-action="edit" data-fav-id="${id}" aria-label="Editar">✏️</button>
                                <button type="button" class="btn btn-outline-danger" data-fav-action="remove" data-fav-id="${id}" aria-label="Remover">✕</button>
                            </div>
                        </li>
                    `;
                }).join('')}
            </ul>
            ${this.pinnedLinesHTML()}
        `;
    },

    clearAll() {
        if (!confirm('Apagar todos os favoritos, alertas e preferências guardados neste dispositivo?')) return;

        Alerts.stop();
        Storage.clearAll();
        location.reload();
    }
};

window.Settings = Settings;
