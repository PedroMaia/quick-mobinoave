/**
 * MAVE Bus Tracking - "Horários" tab: timetable of a line on a chosen day,
 * either every departure (start of the line) or the trips leaving one of its stops
 */

const Timetable = {
    STORAGE_KEY: 'mave_timetable_route',
    ALL_STOPS_LABEL: 'Todas as partidas (início da linha)',
    MAX_RESULTS: 60,   // Items shown in a search list at once
    MAX_DAYS_AHEAD: 30, // Last day that can be picked
    initialized: false,
    day: '',           // Chosen day, 'YYYY-MM-DD' ('' = today)
    routeId: '',       // Chosen line
    stopId: '',        // Chosen stop ('' = departures from the start of the line)
    stopItems: [],     // [{ value, label }] of the chosen line
    stopsRequest: 0,   // Guards against out-of-order stop list loads
    lineCombo: null,
    stopCombo: null,

    /**
     * Called every time the tab becomes visible
     */
    show() {
        if (!this.initialized) this.init();
        this.lineCombo.setText(this.lineLabel());
        if (this.day && this.day <= Schedule.dayISO()) this.day = ''; // App left open past midnight
        this.renderDay();
        this.render();
    },

    init() {
        this.initialized = true;

        document.getElementById('ttDays').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-tt-day]');
            if (btn) this.selectDay(Schedule.dayISO(Number(btn.getAttribute('data-tt-day'))));
        });
        document.getElementById('ttDate').addEventListener('change', (e) => this.selectDay(e.target.value));

        this.lineCombo = this.createCombo('ttLine', 'ttLineList', {
            items: () => this.lineItems(),
            match: (item, term) => item.short.startsWith(term) || item.search.includes(term),
            current: () => this.lineLabel(),
            pick: (value) => this.selectLine(value)
        });
        this.stopCombo = this.createCombo('ttStop', 'ttStopList', {
            items: () => [{ value: '', label: this.ALL_STOPS_LABEL, search: '' }, ...this.stopItems],
            match: (item, term) => item.value === '' || item.search.includes(term),
            current: () => this.stopLabel(),
            pick: (value) => {
                this.stopId = value;
                this.load();
            }
        });

        document.getElementById('ttResult').addEventListener('click', (e) => {
            if (e.target.closest('[data-tt-retry]')) this.load(true);
        });

        let saved = '';
        try {
            saved = localStorage.getItem(this.STORAGE_KEY) || '';
        } catch (error) {
            // Storage blocked: start with no line
        }
        if (saved) this.selectLine(saved, { keepStorage: true });
    },

    // ---------- Search boxes ----------

    /**
     * Lowercase, no accents: "Famalicão" -> "famalicao"
     */
    normalize(text) {
        return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
    },

    /**
     * Text box with a filtered list under it (combobox)
     * @param {string} inputId
     * @param {string} listId
     * @param {object} opts - { items(): [{value, label}], match(item, term), current(): label, pick(value) }
     * @returns {{ setText(text): void }}
     */
    createCombo(inputId, listId, opts) {
        const input = document.getElementById(inputId);
        const list = document.getElementById(listId);
        let shown = [];
        let activeIndex = -1;

        const close = () => {
            list.hidden = true;
            input.setAttribute('aria-expanded', 'false');
            input.removeAttribute('aria-activedescendant');
            activeIndex = -1;
        };

        const highlight = (index) => {
            activeIndex = index;
            list.querySelectorAll('.tt-combo-item').forEach((el, i) => {
                el.classList.toggle('active', i === index);
                el.setAttribute('aria-selected', i === index ? 'true' : 'false');
                if (i === index) {
                    input.setAttribute('aria-activedescendant', el.id);
                    el.scrollIntoView({ block: 'nearest' });
                }
            });
        };

        const open = () => {
            // Text still equal to the current choice: show everything
            const raw = input.value === opts.current() ? '' : input.value;
            const term = this.normalize(raw);
            const all = opts.items();
            const matches = term === '' ? all : all.filter(item => opts.match(item, term));
            shown = matches.slice(0, this.MAX_RESULTS);

            list.innerHTML = shown.length === 0
                ? '<div class="tt-combo-empty">Sem resultados.</div>'
                : shown.map((item, i) => `
                    <button type="button" class="tt-combo-item" role="option" id="${listId}-${i}" data-index="${i}" aria-selected="false" tabindex="-1">
                        ${item.badge || ''}<span>${App.escapeHTML(item.label)}</span>
                    </button>
                `).join('') + (matches.length > shown.length
                    ? `<div class="tt-combo-empty">+${matches.length - shown.length} resultados: escreva mais para filtrar.</div>`
                    : '');
            list.hidden = false;
            input.setAttribute('aria-expanded', 'true');
            activeIndex = -1;
        };

        const choose = (index) => {
            const item = shown[index];
            if (!item) return;
            close();
            opts.pick(item.value);
            input.value = opts.current();
        };

        input.addEventListener('focus', () => {
            input.select();
            open();
        });
        input.addEventListener('input', open);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (list.hidden) open();
                if (shown.length === 0) return;
                const step = e.key === 'ArrowDown' ? 1 : -1;
                highlight((activeIndex + step + shown.length) % shown.length);
            } else if (e.key === 'Enter') {
                if (list.hidden) return;
                e.preventDefault();
                // Enter with nothing highlighted takes the only / first result
                choose(activeIndex >= 0 ? activeIndex : 0);
                input.blur();
            } else if (e.key === 'Escape') {
                close();
                input.value = opts.current();
            }
        });
        input.addEventListener('blur', () => {
            // Let a tap on a result land first
            setTimeout(() => {
                if (document.activeElement === input) return;
                close();
                input.value = opts.current();
            }, 150);
        });
        // mousedown keeps focus in the input so blur doesn't close the list before the click
        list.addEventListener('mousedown', (e) => e.preventDefault());
        list.addEventListener('click', (e) => {
            const btn = e.target.closest('.tt-combo-item');
            if (!btn) return;
            choose(Number(btn.getAttribute('data-index')));
            input.blur();
        });

        return {
            setText(text) {
                if (document.activeElement !== input) input.value = text;
            }
        };
    },

    lineItems() {
        return App.routes.map(route => ({
            value: String(route.id),
            label: `${route.nameShort} – ${route.name}`,
            short: this.normalize(route.nameShort),
            search: this.normalize(`${route.nameShort} ${route.name}`),
            badge: `<span class="badge line-badge" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>`
        }));
    },

    route() {
        return App.routes.find(r => String(r.id) === this.routeId) || null;
    },

    lineLabel() {
        const route = this.route();
        return route ? `${route.nameShort} – ${route.name}` : '';
    },

    stopLabel() {
        if (!this.stopId) return this.ALL_STOPS_LABEL;
        const item = this.stopItems.find(s => s.value === this.stopId);
        return item ? item.label : '';
    },

    // ---------- Day ----------

    /**
     * @param {string} day - 'YYYY-MM-DD' (typed dates may be empty or out of range: back to today)
     */
    selectDay(day) {
        const valid = day > Schedule.dayISO() && day <= Schedule.dayISO(this.MAX_DAYS_AHEAD);
        this.day = valid ? day : '';
        this.renderDay();
        this.load();
    },

    renderDay() {
        const today = Schedule.dayISO();
        const date = document.getElementById('ttDate');
        date.min = today;
        date.max = Schedule.dayISO(this.MAX_DAYS_AHEAD);
        date.value = this.day || today;
        document.querySelectorAll('#ttDays [data-tt-day]').forEach(btn => {
            const active = Schedule.dayISO(Number(btn.getAttribute('data-tt-day'))) === date.value;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
    },

    // ---------- Choices ----------

    /**
     * Pick a line: remember it, list its stops, show its departures
     * @param {string} routeId - '' to clear
     */
    selectLine(routeId, { keepStorage = false } = {}) {
        this.routeId = String(routeId || '');
        this.stopId = '';
        this.stopItems = [];

        if (!keepStorage) {
            try {
                if (this.routeId) localStorage.setItem(this.STORAGE_KEY, this.routeId);
                else localStorage.removeItem(this.STORAGE_KEY);
            } catch (error) {
                // Storage blocked: the choice just isn't remembered
            }
        }

        this.lineCombo.setText(this.lineLabel());
        this.stopCombo.setText(this.ALL_STOPS_LABEL);
        document.getElementById('ttStopWrap').style.display = this.routeId ? '' : 'none';

        this.load();
        if (this.routeId) this.loadStops(this.routeId);
    },

    /**
     * Stops of the line in route order, for the "A partir de" search
     */
    async loadStops(routeId) {
        const request = ++this.stopsRequest;
        try {
            if (!App.routeStopsCache[routeId]) {
                App.routeStopsCache[routeId] = await MaveAPI.getRouteStops(routeId);
            }
            if (App.stopsReady) await App.stopsReady.catch(() => {});
        } catch (error) {
            console.error(`Error loading stops of line ${routeId}:`, error);
            return; // The line's departures still work without the stop search
        }
        if (request !== this.stopsRequest || routeId !== this.routeId) return;

        // Plain names (no "STR:123" code); repeats (one per side of the road) get " · 2", " · 3"...
        const seen = new Map();
        this.stopItems = App.routeStopsCache[routeId].map(id => {
            const stop = App.stopsById.get(id);
            const name = stop ? App.titleCase(stop.name) : `Paragem ${id}`;
            const count = (seen.get(name) || 0) + 1;
            seen.set(name, count);
            const label = count > 1 ? `${name} · ${count}` : name;
            return { value: String(id), label, search: this.normalize(name) };
        });
    },

    // ---------- Timetable ----------

    /**
     * Fetch what the current choice needs, then draw it
     * @param {boolean} force - Ignore the cache (retry)
     */
    async load(force = false) {
        const routeId = this.routeId;
        const stopId = this.stopId;
        const day = this.day;
        if (!routeId) {
            this.render();
            return;
        }

        const request = stopId
            ? Schedule.stopTrips(routeId, stopId, force, day)
            : Schedule.journeys(routeId, force, day);
        this.render(); // Spinner, or cached data right away
        try {
            await request;
        } catch (error) {
            console.error(`Error loading timetable of line ${routeId}:`, error);
        }
        // Still the same choice and the tab is on screen
        if (routeId === this.routeId && stopId === this.stopId && day === this.day && App.activeTab === 'timetable') this.render();
    },

    render() {
        const result = document.getElementById('ttResult');
        const route = this.route();

        if (!this.routeId || !route) {
            result.innerHTML = `
                <p class="text-muted small mb-0">
                    Procure uma linha para ver todas as partidas do dia escolhido. Escolha também uma paragem
                    para ver as viagens que saem dela e a que horas chegam ao fim da linha.
                </p>
            `;
            return;
        }

        const routeId = String(route.id);
        const day = this.day;
        const dayText = Schedule.dayText(day);
        const when = day ? `no dia ${dayText.split(', ').pop()}` : 'hoje'; // "Sem partidas no dia 29 de dezembro."
        const head = `
            <div class="route-head mb-2">
                <span class="line-sign" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>
                <div class="route-head-text"><p class="route-name">${App.escapeHTML(route.name)}</p></div>
            </div>
        `;

        if (!this.stopId) {
            const journeys = Schedule.cachedJourneys(routeId, day);
            const lineKey = Schedule.lineKey(routeId, day);
            let body;
            if (!journeys && !Schedule.isLoading(lineKey) && Schedule.hasFailed(lineKey)) {
                body = Schedule.errorHTML('Não foi possível carregar o horário.', 'data-tt-retry');
            } else if (!journeys) {
                if (!Schedule.isLoading(lineKey)) setTimeout(() => this.load(), 0); // Stale cache
                body = Schedule.loadingHTML('A carregar horário...');
            } else if (journeys.length === 0) {
                body = Schedule.emptyHTML(`Sem partidas ${when}.`);
            } else {
                body = Schedule.groupsHTML(Schedule.lineGroups(route, journeys),
                    `Horas de partida do início da linha. Horário de ${dayText}.`, day);
            }
            result.innerHTML = head + body;
            return;
        }

        const key = Schedule.stopKey(routeId, this.stopId, day);
        const trips = Schedule.cachedStopTrips(routeId, this.stopId, day);
        let body;
        if (!trips && !Schedule.isLoading(key) && Schedule.hasFailed(key)) {
            body = Schedule.errorHTML('Não foi possível carregar as viagens.', 'data-tt-retry');
        } else if (!trips) {
            if (!Schedule.isLoading(key)) setTimeout(() => this.load(), 0); // Stale cache
            body = Schedule.loadingHTML('A carregar viagens...');
        } else if (trips.length === 0) {
            body = Schedule.emptyHTML(`Sem viagens a partir desta paragem ${when}.`);
        } else {
            body = Schedule.groupsHTML(Schedule.stopTripGroups(trips),
                `Horário previsto de ${dayText}: saída desta paragem → chegada ao fim da linha.`, day);
        }
        result.innerHTML = head + body;
    }
};

window.Timetable = Timetable;
