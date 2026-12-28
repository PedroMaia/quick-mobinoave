/**
 * MAVE Bus Tracking - "Install the app" banner for phones
 *
 * Android (Chrome, Edge, Samsung Internet): the browser fires beforeinstallprompt,
 * so our "Instalar" button opens the native install dialog.
 * If the event doesn't come, we explain the browser's own menu (⋮) instead.
 * iOS: there is no install API, so we explain Partilhar → "Adicionar ao ecrã principal".
 * Nothing is shown when the app is already installed (opened from the home screen).
 */

const Install = {
    DISMISS_KEY: 'mave_install_dismissed',
    DISMISS_DAYS: 14,

    deferred: null,      // beforeinstallprompt event (Android), kept until the user taps Instalar
    installed: false,
    FALLBACK_MS: 4000,   // Android: wait this long for the event before explaining the menu
    fallbackTimer: null,
    useFallback: false,

    init() {
        this.installed = this.isStandalone();

        window.addEventListener('beforeinstallprompt', (e) => {
            // Keep the browser's mini-infobar quiet: we show our own banner
            e.preventDefault();
            this.deferred = e;
            this.maybeShow();
            this.refreshSettings();
        });

        window.addEventListener('appinstalled', () => {
            this.installed = true;
            this.deferred = null;
            this.hide();
            this.refreshSettings();
        });

        document.getElementById('installBanner').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-install]');
            if (!btn) return;
            if (btn.getAttribute('data-install') === 'prompt') this.prompt();
            else this.dismiss();
        });

        this.maybeShow();

        if (/Android/i.test(navigator.userAgent)) {
            this.fallbackTimer = setTimeout(() => {
                this.useFallback = true;
                if (!this.deferred) this.maybeShow(); // With the event, the banner is already there
            }, this.FALLBACK_MS);
        }
    },

    /**
     * Opened from the home screen / app launcher
     */
    isStandalone() {
        return ['standalone', 'fullscreen', 'minimal-ui'].some(mode => window.matchMedia(`(display-mode: ${mode})`).matches) ||
            window.navigator.standalone === true;
    },

    isIOS() {
        const ua = navigator.userAgent;
        // iPadOS reports itself as a Mac, but Macs have no touch screen
        return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    },

    isMobile() {
        return this.isIOS() || /Android|Mobi/i.test(navigator.userAgent) || window.matchMedia('(pointer: coarse)').matches;
    },

    /**
     * In-app browsers (Instagram, Facebook, Gmail...) have no "Adicionar ao ecrã principal"
     */
    isIOSInAppBrowser() {
        return /FBAN|FBAV|Instagram|Line\/|GSA\/|Twitter|LinkedInApp/i.test(navigator.userAgent);
    },

    wasDismissedRecently() {
        try {
            const at = parseInt(localStorage.getItem(this.DISMISS_KEY), 10);
            return at > 0 && Date.now() - at < this.DISMISS_DAYS * 24 * 60 * 60 * 1000;
        } catch (error) {
            return false;
        }
    },

    maybeShow() {
        if (this.installed || !this.isMobile() || this.wasDismissedRecently()) return;
        if (!this.deferred && !this.isIOS() && !this.useFallback) return; // Android may still offer installing
        this.show();
    },

    show() {
        const banner = document.getElementById('installBanner');
        banner.innerHTML = `
            <div class="install-banner" role="region" aria-label="Instalar a app">
                <img src="icons/icon-192.png" alt="" class="install-icon" width="40" height="40">
                <div class="install-text">
                    <strong>Instale a app MAVE</strong>
                    <div class="small">${this.instructionsHTML()}</div>
                </div>
                <div class="install-actions">
                    ${this.deferred ? '<button type="button" class="btn btn-sm btn-primary" data-install="prompt">Instalar</button>' : ''}
                    <button type="button" class="btn btn-sm btn-link text-muted" data-install="dismiss">Agora não</button>
                </div>
            </div>
        `;
        banner.style.display = 'block';
    },

    /**
     * Text for the current platform
     * @returns {string} - HTML
     */
    instructionsHTML() {
        if (this.deferred) {
            return 'Abre mais rápido, a partir do ecrã principal, e os alertas funcionam melhor.';
        }
        if (this.isIOS()) {
            if (this.isIOSInAppBrowser()) {
                return 'Abra esta página no <strong>Safari</strong> para a poder instalar.';
            }
            return `Toque em <strong>Partilhar</strong> <span class="ios-share" aria-hidden="true">⬆︎</span> e depois em
                <strong>Adicionar ao ecrã principal</strong>. No iPhone, os alertas só funcionam com a app instalada.`;
        }
        return 'No menu do navegador (⋮), escolha <strong>Instalar app</strong> ou <strong>Adicionar ao ecrã principal</strong>.';
    },

    hide() {
        clearTimeout(this.fallbackTimer); // Answered or installed: don't bring it back
        const banner = document.getElementById('installBanner');
        banner.style.display = 'none';
        banner.innerHTML = '';
    },

    dismiss() {
        try {
            localStorage.setItem(this.DISMISS_KEY, String(Date.now()));
        } catch (error) {
            // Storage unavailable: just hide it for now
        }
        this.hide();
    },

    /**
     * Android: open the native install dialog (must run in a tap)
     */
    async prompt() {
        if (!this.deferred) return;
        const event = this.deferred;
        this.deferred = null; // A prompt event can only be used once
        clearTimeout(this.fallbackTimer);

        try {
            event.prompt();
            const choice = await event.userChoice;
            if (choice.outcome === 'accepted') {
                this.hide();
            } else {
                this.dismiss();
            }
        } catch (error) {
            console.error('Install prompt failed:', error);
            this.hide();
        }
        this.refreshSettings();
    },

    /**
     * "Instalar app" card in Definições (ignores the 14-day dismissal)
     */
    refreshSettings() {
        const box = document.getElementById('settingsInstall');
        if (!box) return;

        if (this.installed) {
            box.innerHTML = '<p class="small mb-0">App instalada ✓</p>';
            return;
        }

        box.innerHTML = `
            <p class="small text-muted">${this.instructionsHTML()}</p>
            ${this.deferred ? '<button type="button" class="btn btn-sm btn-primary" id="settingsInstallBtn">Instalar app</button>' : ''}
        `;
        const btn = document.getElementById('settingsInstallBtn');
        if (btn) btn.addEventListener('click', () => this.prompt());
    }
};

window.Install = Install;
