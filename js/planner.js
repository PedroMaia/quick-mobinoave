/**
 * MAVE Bus Tracking - Origin → destination search, in the "Origem e destino" pane of the "Linhas" tab.
 *
 * The API has no trip planner, so it's worked out here: stops within walking distance of both
 * ends, lines that serve both, then the timetable of those lines. A line only counts when the
 * trip reaches the origin's stop before the destination's. Direct trips only (no transfers).
 */

const Planner = {
    INDEX_KEY: 'mave_route_stops',             // Stops of every line, kept for a week
    INDEX_TTL_MS: 7 * 24 * 60 * 60 * 1000,
    CONCURRENCY: 6,
    WALK_METERS: 800,
    WALK_METERS_FAR: 1500,     // Tried when there's no stop within WALK_METERS
    WALKABLE_METERS: 1500,     // Ends this close: also say how long the walk is
    MAX_RESULTS: 5,
    TRIPS_PER_LINE: 3,         // Best trip + the next two
    MAX_TRIPS_READ: 12,        // Per line and direction
    MAX_DAYS_AHEAD: 30,
    MAX_STOP_ITEMS: 8,

    ends: {
        from: { kind: 'gps', label: 'A minha localização' }, // { kind: 'gps'|'point', label, lat, lon, stopId, places }
        to: null
    },
    typed: { from: null, to: null }, // Text written but not picked from the list yet
    combos: {},
    request: 0,       // Guards against slow answers after a new search
    stopItems: null,  // Search list of the stops, built once per stop load

    init() {
        ['from', 'to'].forEach(side => {
            const id = side === 'from' ? 'planFrom' : 'planTo';
            // Before the combo's own listener: typing replaces the old choice
            document.getElementById(id).addEventListener('input', (e) => {
                this.ends[side] = null;
                this.typed[side] = e.target.value.trim() || null;
            });
            this.combos[side] = Timetable.createCombo(id, `${id}List`, {
                items: () => this.items(side),
                match: () => true, // items() already filters
                current: () => this.labelOf(side),
                pick: (value) => this.pick(side, value)
            });
            this.combos[side].setText(this.labelOf(side));
        });

        document.getElementById('planSwap').addEventListener('click', () => {
            this.ends = { from: this.ends.to, to: this.ends.from };
            this.typed = { from: this.typed.to, to: this.typed.from };
            this.combos.from.setText(this.labelOf('from'));
            this.combos.to.setText(this.labelOf('to'));
        });

        document.getElementById('planWhen').addEventListener('change', (e) => {
            if (e.target.value === 'at') this.showDateTime(this.localDateTime(new Date()));
            else document.getElementById('planAt').hidden = true;
        });

        document.getElementById('planForm').addEventListener('submit', (e) => {
            e.preventDefault();
            this.search();
        });

        document.getElementById('planResult').addEventListener('click', (e) => {
            if (e.target.closest('[data-plan-retry]')) {
                this.search();
                return;
            }
            if (e.target.closest('[data-plan-tomorrow]')) {
                const { day } = this.when();
                document.getElementById('planWhen').value = 'at';
                const base = day ? new Date(`${day}T12:00:00`) : new Date();
                base.setDate(base.getDate() + 1);
                base.setHours(6, 0, 0, 0);
                this.showDateTime(this.localDateTime(base));
                this.search();
                return;
            }
            const card = e.target.closest('[data-plan-stop]');
            if (card) App.selectStop(card.getAttribute('data-plan-stop'), { routeIds: [card.getAttribute('data-plan-route')] });
        });
    },

    // ---------- Choosing the two ends ----------

    labelOf(side) {
        return this.typed[side] || (this.ends[side] ? this.ends[side].label : '');
    },

    /**
     * Options under a box: addresses just found, or stops matching the text + "look up this address"
     */
    items(side) {
        const end = this.ends[side];
        if (end && end.places) {
            return end.places.map((place, i) => ({ value: `place:${i}`, label: `📍 ${this.shortAddress(place.name)}` }));
        }

        const text = this.typed[side];
        const gps = { value: 'gps', label: '📍 A minha localização' };
        if (!text) {
            const favorites = Storage.getFavorites()
                .filter(fav => App.groupByStopId.get(fav.id))
                .map(fav => ({ value: `stop:${fav.id}`, label: `★ ${FavHome.labelOf(fav)}` }));
            return [gps, ...favorites];
        }

        const words = Timetable.normalize(text).split(/\s+/);
        const stops = this.searchableStops()
            .filter(item => words.every(word => item.search.includes(word)))
            .sort((a, b) => b.search.startsWith(words[0]) - a.search.startsWith(words[0]))
            .slice(0, this.MAX_STOP_ITEMS);
        const address = text.length >= 3 ? [{ value: `address:${text}`, label: `🔍 Procurar morada ou localidade «${text}»` }] : [];
        return [...stops, ...address, gps];
    },

    searchableStops() {
        if (!this.stopItems || this.stopItems.source !== App.stopGroups) {
            this.stopItems = {
                source: App.stopGroups,
                list: App.stopGroups.filter(group => group.position).map(group => ({
                    value: `stop:${group.id}`,
                    label: App.titleCase(group.name),
                    search: Timetable.normalize(`${group.name} ${group.nameShort}`)
                }))
            };
        }
        return this.stopItems.list;
    },

    pick(side, value) {
        const [kind, ...rest] = value.split(':');
        const arg = rest.join(':');
        this.typed[side] = null;
        if (kind === 'gps') {
            this.ends[side] = { kind: 'gps', label: 'A minha localização' };
        } else if (kind === 'stop') {
            const group = App.groupByStopId.get(arg);
            if (!group) return;
            this.ends[side] = {
                kind: 'point', label: App.titleCase(group.name), stopId: group.id,
                lat: group.position.lat, lon: group.position.lon
            };
        } else if (kind === 'place') {
            this.setPlace(side, this.ends[side].places[Number(arg)]);
        } else {
            this.findAddress(side, arg);
        }
    },

    setPlace(side, place) {
        this.ends[side] = { kind: 'point', label: this.shortAddress(place.name), lat: place.lat, lon: place.lon };
        this.combos[side].setText(this.labelOf(side));
    },

    /**
     * Look an address up (only when asked to: Nominatim's rules). Several matches: offer them,
     * with the first one already chosen.
     */
    findAddress(side, text) {
        const end = { kind: 'point', label: text, pending: null };
        this.ends[side] = end;
        this.typed[side] = null;
        end.pending = (async () => {
            try {
                const places = await Geo.searchAddress(text);
                if (this.ends[side] !== end) return; // Chose something else meanwhile
                if (places.length === 0) {
                    end.error = `Não encontrámos «${text}».`;
                    this.message(end.error);
                    return;
                }
                this.setPlace(side, places[0]);
                const writing = document.activeElement && document.activeElement.matches('input, select');
                if (places.length > 1 && !this.searching && !writing && App.activeTab === 'lines') {
                    this.ends[side].places = places;
                    document.getElementById(side === 'from' ? 'planFrom' : 'planTo').focus(); // Opens the list
                }
            } catch (error) {
                end.error = error.message;
                if (this.ends[side] === end) this.message(error.message);
            }
        })();
    },

    /** First parts of a long address: "Rua X, Ribeirão, Vila Nova de Famalicão" */
    shortAddress(name) {
        return String(name || '').split(',').slice(0, 3).map(part => part.trim()).join(', ');
    },

    // ---------- When ----------

    /** Date -> value of a datetime-local input, in local time */
    localDateTime(date) {
        const pad = n => String(n).padStart(2, '0');
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
    },

    showDateTime(value) {
        const input = document.getElementById('planAt');
        input.min = `${Schedule.dayISO()}T00:00`;
        input.max = `${Schedule.dayISO(this.MAX_DAYS_AHEAD)}T23:59`;
        input.value = value;
        input.hidden = false;
    },

    /**
     * @returns {{ day: string, seconds: number }} - day '' = today; seconds since midnight
     */
    when() {
        const value = document.getElementById('planAt').value;
        if (document.getElementById('planWhen').value !== 'at' || !value) return { day: '', seconds: Schedule.nowSeconds() };
        const [date, time] = value.split('T');
        const [hours, minutes] = time.split(':').map(Number);
        return { day: date === Schedule.dayISO() ? '' : date, seconds: hours * 3600 + minutes * 60 };
    },

    // ---------- Search ----------

    async search() {
        const request = ++this.request;
        const current = () => request === this.request;
        const button = document.getElementById('planSubmit');
        this.searching = true;
        button.disabled = true;
        this.loading('A procurar linhas...');

        try {
            const when = this.when();
            if (!this.labelOf('to')) throw this.userError('Escolha o destino.'); // Before asking for the location
            const from = await this.resolve('from');
            const to = await this.resolve('to');
            await this.loadIndex((done, total) => {
                if (current()) this.loading(`A ler as paragens das linhas (${done} de ${total}). Só demora na primeira vez...`);
            });
            if (!current()) return;
            this.loading('A comparar horários...');
            const result = await this.compute(from, to, when);
            if (current()) this.render(result, when);
        } catch (error) {
            if (!current()) return;
            console.error('Error searching lines:', error);
            this.message(error.userMessage || 'Não foi possível procurar as linhas.', !error.userMessage);
        } finally {
            if (current()) {
                this.searching = false;
                button.disabled = false;
            }
        }
    },

    userError(message) {
        return Object.assign(new Error(message), { userMessage: message });
    },

    /**
     * Coordinates of one end (asks for the location, or waits for its address)
     */
    async resolve(side) {
        const name = side === 'from' ? 'a origem' : 'o destino';
        const text = this.typed[side];

        if (text) {
            // Written but nothing picked from the list: a stop with that exact name, or an address
            const stop = this.searchableStops().find(item => Timetable.normalize(item.label) === Timetable.normalize(text));
            if (stop) this.pick(side, stop.value);
            else this.findAddress(side, text);
        } else if (this.ends[side] && this.ends[side].error) {
            this.findAddress(side, this.ends[side].label); // Try again
        }
        if (this.ends[side] && this.ends[side].pending) await this.ends[side].pending;

        const end = this.ends[side];
        if (!end) throw this.userError(`Escolha ${name}.`);
        if (end.error) throw this.userError(end.error);
        if (end.kind !== 'gps') return end;
        try {
            const pos = await Geo.getPosition();
            return { ...end, lat: pos.lat, lon: pos.lon };
        } catch (error) {
            throw this.userError(`${error.message} Também pode escrever ${name}.`);
        }
    },

    /**
     * Stops of every line, in App.routeStopsCache (saved for a week: the first search reads ~90 lines)
     * @param {Function} onProgress - (done, total)
     */
    async loadIndex(onProgress) {
        if (App.stopsReady) await App.stopsReady;
        if (App.stops.length === 0) await App.loadStops();
        if (App.routes.length === 0) await App.loadRoutes();
        if (App.stops.length === 0 || App.routes.length === 0) throw new Error('Stops or lines unavailable');

        try {
            const saved = JSON.parse(localStorage.getItem(this.INDEX_KEY));
            if (saved && Date.now() - saved.at < this.INDEX_TTL_MS) {
                Object.entries(saved.routes).forEach(([id, stops]) => {
                    if (!App.routeStopsCache[id]) App.routeStopsCache[id] = stops;
                });
            }
        } catch (error) {
            // Storage blocked or damaged: read the lines again
        }

        const missing = App.routes.filter(route => !App.routeStopsCache[route.id]);
        if (missing.length === 0) return;

        let done = 0;
        onProgress(0, missing.length);
        await Schedule.mapLimit(missing, this.CONCURRENCY, async (route) => {
            try {
                App.routeStopsCache[route.id] = await MaveAPI.getRouteStops(route.id);
            } finally {
                onProgress(++done, missing.length);
            }
        });

        try {
            localStorage.setItem(this.INDEX_KEY, JSON.stringify({ at: Date.now(), routes: App.routeStopsCache }));
        } catch (error) {
            // Storage full or blocked: read again next time
        }
    },

    /**
     * Stops within walking distance (each side of the road on its own)
     * @returns {{ stops: Map<string, number>, far: boolean }} - Stop ID -> metres
     */
    stopsNear(point) {
        const within = (radius) => {
            const stops = new Map();
            App.stops.forEach(stop => {
                const meters = Geo.distanceMeters(point.lat, point.lon, stop.position.lat, stop.position.lon);
                if (meters <= radius) stops.set(String(stop.id), meters);
            });
            return stops;
        };
        const near = within(this.WALK_METERS);
        return near.size > 0 ? { stops: near, far: false } : { stops: within(this.WALK_METERS_FAR), far: true };
    },

    /** Seconds to walk some metres (0 when already there) */
    walkSeconds(meters) {
        return meters < 30 ? 0 : Geo.walkMinutes(meters) * 60;
    },

    async compute(from, to, when) {
        const origin = this.stopsNear(from);
        const destination = this.stopsNear(to);
        const serves = (route, stops) => (App.routeStopsCache[route.id] || []).some(id => stops.has(String(id)));

        const result = {
            from, to,
            meters: Geo.distanceMeters(from.lat, from.lon, to.lat, to.lon),
            noOrigin: origin.stops.size === 0,
            noDestination: destination.stops.size === 0,
            far: origin.far || destination.far,
            unread: App.routes.filter(route => !App.routeStopsCache[route.id]).length,
            originLines: App.routes.filter(route => serves(route, origin.stops)),
            destinationLines: App.routes.filter(route => serves(route, destination.stops)),
            options: [],
            late: false,   // A line may link both ends, but has no trip left that day
            failed: 0
        };

        const candidates = result.originLines.filter(route => result.destinationLines.includes(route));
        const lines = await Schedule.mapLimit(candidates, this.CONCURRENCY,
            route => this.lineOption(route, origin.stops, destination.stops, when));
        lines.forEach(line => {
            if (!line) result.failed++;
            else if (line.trips.length > 0) result.options.push(line);
            else if (line.late) result.late = true;
        });

        result.options.sort((a, b) => this.compareTrips(a.trips[0], b.trips[0]));
        result.options = result.options.slice(0, this.MAX_RESULTS);
        return result;
    },

    /** Earliest at the destination first (to the minute), then the shortest walk */
    compareTrips(a, b) {
        return Math.floor(a.reached / 60) - Math.floor(b.reached / 60) || a.walk - b.walk;
    },

    /**
     * The next useful trips of one line
     * @returns {Promise<{ route, trips: Array, late: boolean }>} - Best trip first, then the next departures
     */
    async lineOption(route, originStops, destinationStops, when) {
        const journeys = await Schedule.journeys(route.id, false, when.day);
        const left = journeys.filter(j => {
            const end = j.endTime < j.startTime ? j.endTime + 86400 : j.endTime; // Ends after midnight
            return !(end < when.seconds);
        });

        let late = left.length === 0; // Direction unknown, but nothing runs any more
        const perDirection = await Promise.all([...new Set(left.map(j => j.direction))].map(async (direction) => {
            const trips = [];
            let linked = false;
            let misses = 0;
            for (const journey of left.filter(j => j.direction === direction).slice(0, this.MAX_TRIPS_READ)) {
                const details = await Schedule.details(route.id, journey.id);
                const ride = this.rideOf(details.circulations || [], originStops, destinationStops, when.seconds);
                linked = linked || ride.linked;
                if (ride.trip) trips.push(ride.trip);
                // Twice without both ends in this order: it's the way back
                if (!ride.linked && !linked && ++misses >= 2) break;
                if (trips.length >= this.TRIPS_PER_LINE) break;
            }
            if (linked && trips.length === 0) late = true;
            return trips;
        }));

        const trips = perDirection.flat().sort((a, b) => this.compareTrips(a, b));
        const [best, ...others] = trips;
        const next = others
            .filter(trip => trip.leaves > best.leaves)
            .sort((a, b) => a.leaves - b.leaves)
            .slice(0, this.TRIPS_PER_LINE - 1);
        return { route, trips: best ? [best, ...next] : [], late };
    },

    /**
     * Where to get on and off one trip
     * @param {Array} circulations - Stops of the trip with their times
     * @param {number} earliest - Leaving the origin, seconds since midnight
     * @returns {{ linked: boolean, trip: object|null }} - linked: serves both ends in this order, at any time
     */
    rideOf(circulations, originStops, destinationStops, earliest) {
        let linked = false;
        let seenOrigin = false;
        let on = null;    // Best stop to get on so far
        let best = null;
        let previous = 0;
        const last = circulations[circulations.length - 1];

        circulations.forEach(c => {
            let time = typeof c.departureTime === 'number' ? c.departureTime : c.arrivalTime;
            if (!c.stage || typeof time !== 'number') return;
            if (time < previous - 43200) time += 86400; // Past midnight
            previous = time;
            const id = String(c.stage.id);

            if (destinationStops.has(id) && seenOrigin) {
                linked = true;
                if (on) {
                    const meters = destinationStops.get(id);
                    const trip = {
                        leaves: on.time,
                        arrives: time,
                        reached: time + this.walkSeconds(meters),
                        walk: on.meters + meters,
                        on,
                        off: { stage: c.stage, meters },
                        heading: last.stage && last.stage.name ? App.titleCase(last.stage.name) : ''
                    };
                    if (!best || this.compareTrips(trip, best) < 0) best = trip;
                }
            }
            if (originStops.has(id)) {
                seenOrigin = true;
                const meters = originStops.get(id);
                if (time >= earliest + this.walkSeconds(meters) && (!on || meters < on.meters)) {
                    on = { stage: c.stage, time, meters };
                }
            }
        });
        return { linked, trip: best };
    },

    // ---------- Render ----------

    loading(text) {
        document.getElementById('planResult').innerHTML = Schedule.loadingHTML(text);
    },

    message(text, retry = false) {
        document.getElementById('planResult').innerHTML = retry
            ? Schedule.errorHTML(text, 'data-plan-retry')
            : Schedule.emptyHTML(text);
    },

    time(seconds) {
        return App.formatTime(seconds % 86400);
    },

    sign(route) {
        return `<span class="line-sign" style="background-color: #${App.escapeHTML(route.color || '6c757d')}">${App.escapeHTML(route.nameShort)}</span>`;
    },

    walkText(meters) {
        const seconds = this.walkSeconds(meters);
        return seconds === 0 ? '' : `a pé ~${seconds / 60} min`;
    },

    render(result, when) {
        const box = document.getElementById('planResult');
        const notes = [];
        if (result.meters <= this.WALKABLE_METERS) notes.push(`A pé são cerca de ${Geo.walkMinutes(result.meters)} min.`);
        if (result.unread + result.failed > 0) notes.push('Algumas linhas não puderam ser lidas: pode haver mais opções.');

        if (result.options.length > 0) {
            if (result.far) notes.push('Não há paragens a menos de 800 m de um dos pontos: procurámos até 1,5 km.');
            notes.push(`Horário previsto de ${Schedule.dayText(when.day)}, só viagens directas. Os minutos a pé são em linha recta.`);
            box.innerHTML = `
                <h2 class="fav-block-title mb-2">Melhores linhas</h2>
                ${result.options.map(option => this.optionHTML(option)).join('')}
                ${notes.map(note => `<p class="schedule-note">${App.escapeHTML(note)}</p>`).join('')}
            `;
            return;
        }

        let text;
        if (result.noOrigin || result.noDestination) {
            text = `Não há paragens da MAVE a menos de 1,5 km ${result.noOrigin ? 'da origem' : 'do destino'}.`;
        } else if (result.late) {
            text = when.day ? 'Sem mais viagens directas nesse dia a partir dessa hora.' : 'Sem mais viagens directas hoje a partir dessa hora.';
        } else {
            text = 'Não encontrámos uma linha directa entre estes dois pontos. Pode ser preciso mudar de autocarro.';
        }
        const linesHTML = (title, routes) => routes.length === 0 ? '' : `
            <p class="small text-muted mb-1">${title}</p>
            <div class="plan-lines mb-2">${routes.map(route => this.sign(route)).join('')}</div>
        `;
        box.innerHTML = `
            <div class="plan-card mb-3">
                <p class="mb-0">${App.escapeHTML(text)}</p>
                ${result.late ? '<button type="button" class="btn btn-outline-primary" data-plan-tomorrow>Ver no dia seguinte</button>' : `
                    <div>
                        ${linesHTML('Linhas perto da origem', result.originLines)}
                        ${linesHTML('Linhas perto do destino', result.destinationLines)}
                    </div>
                `}
                ${notes.map(note => `<p class="schedule-note mb-0">${App.escapeHTML(note)}</p>`).join('')}
            </div>
        `;
    },

    optionHTML({ route, trips }) {
        const [best, ...next] = trips;
        const stopName = ({ stage }) => App.escapeHTML(App.titleCase(stage.name || ''));
        const walkOn = this.walkText(best.on.meters);
        const walkOff = this.walkText(best.off.meters);
        return `
            <button type="button" class="plan-option" data-plan-stop="${App.escapeHTML(String(best.on.stage.id))}" data-plan-route="${App.escapeHTML(String(route.id))}">
                <span class="plan-option-head">
                    ${this.sign(route)}
                    <span class="plan-heading">→ ${App.escapeHTML(best.heading || App.titleCase(route.name))}</span>
                </span>
                <span class="plan-step"><strong>${this.time(best.leaves)}</strong><span>${stopName(best.on)}${walkOn ? ` <span class="plan-walk">· ${walkOn} até lá</span>` : ''}</span></span>
                <span class="plan-step"><strong>${this.time(best.arrives)}</strong><span>${stopName(best.off)}${walkOff ? ` <span class="plan-walk">· depois ${walkOff}</span>` : ''}</span></span>
                ${next.length > 0 ? `<span class="plan-walk">Partidas seguintes: ${next.map(trip => this.time(trip.leaves)).join(' · ')}</span>` : ''}
            </button>
        `;
    }
};

window.Planner = Planner;
