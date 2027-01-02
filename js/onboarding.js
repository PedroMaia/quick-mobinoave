/**
 * MAVE Bus Tracking - First visit: welcome page, 3-step start helper on the real Paragens screen,
 * and (on phones) a suggestion to install the app.
 * Everything is a modal <dialog>, so focus stays inside and Esc closes it.
 */

const Onboarding = {
    KEY: 'mave_onboarding_done',
    // Any of these means the app was already used before this feature existed
    USED_KEYS: ['mave_alert_minutes', 'mave_alert_sound', 'mave_nearby_radius', 'mave_nearby_manual',
        'mave_install_dismissed', 'mave_stop_sort'],
    GAP: 12, // Space around the helper's card (px)

    // Also shown at the top of the help page
    STEPS: [
        {
            title: 'Procure',
            text: 'Escreva o nome de uma paragem ou o número de uma linha.',
            target: '#stopsSearchForm'
        },
        {
            title: 'Escolha a paragem',
            text: 'Toque numa paragem no mapa para a abrir.',
            target: '#stopsMap'
        },
        {
            title: 'Veja as chegadas',
            text: 'Aqui vê os minutos que faltam ou a hora de partida.',
            target: '#sheetArrivals'
        }
    ],

    dialog: null,        // Open <dialog>, one at a time
    step: -1,            // Current step of the helper (-1 = closed)
    target: null,        // Element highlighted now
    firstRun: false,     // Started from the welcome page: suggest installing at the end
    wasExpanded: false,  // State of the Paragens map before the helper
    observer: null,

    /**
     * First visit: show the welcome page
     */
    init() {
        this.place = this.place.bind(this);

        // The browser may allow installing (or finish it) while the suggestion is open
        window.addEventListener('beforeinstallprompt', () => this.renderInstall());
        window.addEventListener('appinstalled', () => this.renderInstall());

        // A notification opens its stop: don't get in the way
        if (new URLSearchParams(location.search).has('stop')) return;
        if (this.isNewUser()) this.showWelcome();
    },

    isNewUser() {
        try {
            if (localStorage.getItem(this.KEY)) return false;
            const used = Storage.getFavorites().length > 0 || Storage.getAlerts().length > 0 ||
                Storage.getPinnedLines().length > 0 || Storage.getMapViews().length > 0 ||
                this.USED_KEYS.some(key => localStorage.getItem(key) !== null);
            if (used) this.markDone();
            return !used;
        } catch (error) {
            return false; // Storage unavailable: it would come back on every visit
        }
    },

    markDone() {
        try {
            localStorage.setItem(this.KEY, '1');
        } catch (error) {
            // Storage unavailable
        }
    },

    /**
     * Open a modal dialog
     * @param {string} className
     * @param {string} labelledBy - ID of its title
     * @param {string} html
     * @param {Function} onEscape
     */
    openDialog(className, labelledBy, html, onEscape) {
        this.closeDialog();
        const dialog = document.createElement('dialog');
        dialog.className = `onb ${className}`;
        dialog.setAttribute('aria-labelledby', labelledBy);
        dialog.innerHTML = html;
        dialog.addEventListener('cancel', (e) => {
            e.preventDefault();
            onEscape();
        });
        document.body.appendChild(dialog);
        this.dialog = dialog;
        dialog.showModal();
        return dialog;
    },

    /**
     * Focus the main button. While the page is still loading the browser may ignore focus(),
     * leaving the dialog itself focused: check, and try again for up to a second.
     * @param {HTMLElement} button
     */
    focusButton(button, tries = 10) {
        if (!button.isConnected) return; // Another step or dialog took its place
        const active = document.activeElement;
        if (active === button) return;
        // First call moves the focus; retries never take it from a button the user reached
        if (tries === 10 || active === this.dialog || active === document.body) button.focus({ preventScroll: true });
        if (tries > 0) setTimeout(() => this.focusButton(button, tries - 1), 100);
    },

    closeDialog() {
        if (!this.dialog) return;
        this.dialog.close();
        this.dialog.remove();
        this.dialog = null;
    },

    // ---------- Welcome page ----------

    showWelcome() {
        const skip = () => {
            this.markDone();
            this.closeDialog();
            this.suggestInstall();
        };
        const dialog = this.openDialog('onb-welcome', 'welcomeTitle', `
            <div class="onb-welcome-body">
                <img src="icons/icon-192.png" alt="" width="88" height="88" class="install-icon">
                <h2 id="welcomeTitle" class="onb-welcome-title">Bem-vindo à <span translate="no">MAVE</span></h2>
                <p class="onb-welcome-text">Veja quando passa o próximo autocarro na sua paragem, em tempo real.</p>
                <button type="button" class="btn btn-primary onb-btn" data-onb="start">Começar</button>
                <button type="button" class="btn btn-link onb-btn" data-onb="skip">Saltar</button>
            </div>
        `, skip);

        dialog.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-onb]');
            if (!btn) return;
            if (btn.getAttribute('data-onb') === 'start') {
                this.markDone();
                this.start({ firstRun: true });
            } else {
                skip();
            }
        });
    },

    // ---------- Start helper ----------

    /**
     * Run the 3 steps on the Paragens screen
     * @param {object} options - { firstRun: opened from the welcome page }
     */
    start(options = {}) {
        this.firstRun = Boolean(options.firstRun);
        App.showTab('stops');
        this.wasExpanded = StopsMap.expanded;
        if (StopsMap.sheetStop) StopsMap.closeSheet();
        StopsMap.setExpanded(true); // The small preview has no search field
        document.getElementById('stopsScreen').scrollIntoView({ behavior: 'instant', block: 'start' });

        const dialog = this.openDialog('onb-tour', 'tourTitle', `
            <div class="tour-spot" aria-hidden="true"></div>
            <div class="tour-pos" aria-live="polite"></div>
        `, () => this.finish());
        dialog.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-tour]');
            if (!btn) return;
            if (btn.getAttribute('data-tour') === 'next' && this.step < this.STEPS.length - 1) {
                this.showStep(this.step + 1);
            } else {
                this.finish();
            }
        });

        // The page moves under the helper: late banners, arrivals loading, rotation, scrolling
        this.observer = new ResizeObserver(this.place);
        window.addEventListener('resize', this.place);
        window.addEventListener('scroll', this.place, { passive: true });

        this.showStep(0);
    },

    showStep(index) {
        this.step = index;
        const step = this.STEPS[index];
        const last = index === this.STEPS.length - 1;

        if (last) this.openExampleStop();

        this.dialog.querySelector('.tour-pos').innerHTML = `
            <div class="tour-card">
                <p class="tour-count">${index + 1}/${this.STEPS.length}</p>
                <h2 id="tourTitle" class="tour-title">${step.title}</h2>
                <p class="tour-text">${step.text}</p>
                <div class="tour-actions">
                    ${last ? '' : '<button type="button" class="btn btn-link" data-tour="skip">Saltar</button>'}
                    <button type="button" class="btn btn-primary" data-tour="next">${last ? 'Concluir' : 'Seguinte'}</button>
                </div>
            </div>
        `;
        this.setTarget();
        this.focusButton(this.dialog.querySelector('[data-tour="next"]'));
    },

    /**
     * Highlight the element of the current step (the map while the stops haven't loaded)
     */
    setTarget() {
        this.target = document.querySelector(this.STEPS[this.step].target) || document.getElementById('stopsMap');
        this.observer.disconnect();
        this.observer.observe(document.body);
        this.observer.observe(this.target);
        this.place();
    },

    /**
     * Last step: open the card of a real stop
     */
    async openExampleStop() {
        if (App.stopGroups.length === 0) {
            await App.stopsReady;
            if (this.step !== this.STEPS.length - 1) return; // Closed meanwhile
        }
        const stop = this.exampleStop();
        if (!stop) return; // Stops failed to load
        StopsMap.openSheet(stop, { fly: true, note: 'Paragem de exemplo' });
        this.setTarget();
    },

    /**
     * A favorite, else the stop nearest to the user, else a bus station in the region
     * @returns {object|undefined} - Stop group
     */
    exampleStop() {
        const favorite = Storage.getFavorites().map(fav => App.groupByStopId.get(fav.id)).find(Boolean);
        if (favorite) return favorite;

        const me = StopsMap.userMarker && StopsMap.userMarker.getLatLng();
        const [lat, lon] = me ? [me.lat, me.lng] : Nearby.REGION_CENTER;
        const withPosition = App.stopGroups.filter(stop => stop.position);
        const stations = withPosition.filter(stop => /rodovi[aá]ri[ao]/i.test(stop.name));
        const candidates = !me && stations.length > 0 ? stations : withPosition;
        const distance = stop => Geo.distanceMeters(lat, lon, stop.position.lat, stop.position.lon);
        return candidates.reduce((best, stop) => (!best || distance(stop) < distance(best) ? stop : best), undefined);
    },

    /**
     * Put the highlight around the target, and the card where it doesn't cover it
     */
    place() {
        if (this.step < 0 || !this.dialog) return;
        const rect = this.target.getBoundingClientRect();
        if (rect.width === 0) { // Another page was opened (e.g. from a notification)
            this.finish();
            return;
        }

        const pos = this.dialog.querySelector('.tour-pos');
        const spot = this.dialog.querySelector('.tour-spot');
        const width = this.dialog.clientWidth;
        const height = this.dialog.clientHeight;
        const cardWidth = pos.offsetWidth;
        const cardHeight = pos.offsetHeight;
        const gap = this.GAP;

        // Kept inside the screen, so the outline is always visible
        const left = Math.max(rect.left - 4, 4);
        const top = Math.max(rect.top - 4, 4);
        const right = Math.min(rect.right + 4, width - 4);
        const bottom = Math.min(rect.bottom + 4, height - 4);

        let x = (left + right - cardWidth) / 2;
        let y;
        if (height - bottom >= cardHeight + gap * 2) {
            y = bottom + gap;
        } else if (top >= cardHeight + gap * 2) {
            y = top - gap - cardHeight;
        } else if (width - right >= cardWidth + gap * 2) {
            x = right + gap;
            y = top;
        } else {
            y = bottom - gap - cardHeight; // Fills the screen (the map): over its lower part
        }
        x = Math.max(gap, Math.min(x, width - cardWidth - gap));
        y = Math.max(gap, Math.min(y, height - cardHeight - gap));

        spot.style.left = `${left}px`;
        spot.style.top = `${top}px`;
        spot.style.width = `${Math.max(0, right - left)}px`;
        spot.style.height = `${Math.max(0, bottom - top)}px`;
        pos.style.left = `${x}px`;
        pos.style.top = `${y}px`;
    },

    /**
     * Done or skipped: leave the Paragens screen as it was
     */
    finish() {
        if (this.step < 0) return;
        this.step = -1;
        this.target = null;
        this.observer.disconnect();
        window.removeEventListener('resize', this.place);
        window.removeEventListener('scroll', this.place);
        this.closeDialog();

        if (StopsMap.sheetStop) StopsMap.closeSheet();
        StopsMap.setExpanded(this.wasExpanded);
        if (this.firstRun) this.suggestInstall();
    },

    // ---------- Install suggestion (phones) ----------

    /**
     * After the first visit's welcome or helper. Later visits keep the banner (Install.maybeShow).
     */
    suggestInstall() {
        if (Install.installed || !Install.isMobile() || Install.wasDismissedRecently()) return;

        const dialog = this.openDialog('onb-install', 'installTitle', '<div class="onb-install-card"></div>', () => this.closeDialog());
        dialog.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-onb]');
            if (!btn) return;
            const action = btn.getAttribute('data-onb');
            this.closeDialog();
            if (action === 'install') Install.prompt(); // Inside the tap, as the browser requires
            else if (action === 'later') Install.dismiss();
            // 'ok': the banner stays, with the same instructions at hand
        });
        this.renderInstall();
    },

    renderInstall() {
        const card = this.dialog && this.dialog.querySelector('.onb-install-card');
        if (!card) return;
        if (Install.installed) {
            this.closeDialog();
            return;
        }
        card.innerHTML = `
            <div class="onb-install-head">
                <img src="icons/icon-192.png" alt="" width="56" height="56" class="install-icon">
                <h2 id="installTitle" class="tour-title">Instale a app no telemóvel</h2>
            </div>
            <p class="tour-text">${Install.instructionsHTML()}</p>
            <div class="tour-actions">
                <button type="button" class="btn btn-link" data-onb="later">Agora não</button>
                ${Install.deferred
                    ? '<button type="button" class="btn btn-primary" data-onb="install">Instalar</button>'
                    : '<button type="button" class="btn btn-primary" data-onb="ok">Percebi</button>'}
            </div>
        `;
        this.focusButton(card.querySelector('.btn-primary'));
    }
};

window.Onboarding = Onboarding;
