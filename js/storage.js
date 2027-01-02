/**
 * MAVE Bus Tracking - Storage Module
 * localStorage for favorite stops (cookie fallback) and arrival alerts
 */

const Storage = {
    FAVORITES_KEY: 'mave_favorites',      // Favorites live in localStorage
    COOKIE_NAME: 'mave_favorite_stops',   // Older versions kept favorites in this cookie
    LEGACY_COOKIE_NAME: 'mave_recent_stops',
    MAX_FAVORITES: 20,
    EXPIRY_DAYS: 365,        // Cookie fallback expires in 1 year
    ALERTS_KEY: 'mave_alerts', // Arrival alerts live in localStorage
    MAX_ALERTS: 10,
    MAP_VIEWS_KEY: 'mave_map_views', // Saved line sets for the Mapa tab
    MAX_MAP_VIEWS: 10,
    PINNED_LINES_KEY: 'mave_pinned_lines', // Lines pinned to "Acesso rápido"
    MAX_PINNED_LINES: 10,
    // Every localStorage key the app uses (for "Limpar todos os dados")
    APP_KEYS: ['mave_favorites', 'mave_alerts', 'mave_alert_minutes', 'mave_alert_sound', 'mave_nearby_radius', 'mave_nearby_manual', 'mave_install_dismissed', 'mave_map_views', 'mave_timetable_route', 'mave_pinned_lines', 'mave_stop_sort', 'mave_simulate', 'mave_route_stops', 'mave_onboarding_done'],

    /**
     * Get favorite stops
     * @returns {Array} - [{ id, name, nameShort, label?, routeIds?, commute? }]
     *   label: custom name (defaults to name); routeIds: lines to show (empty/missing = all)
     *   commute: 'out' (daily trip, morning) or 'back' (afternoon); at most one favorite each
     */
    getFavorites() {
        try {
            const raw = localStorage.getItem(this.FAVORITES_KEY);
            if (raw !== null) {
                const favorites = JSON.parse(raw);
                return Array.isArray(favorites) ? favorites : [];
            }

            // First run after the move from cookies: migrate them once
            const fromCookie = this.readFavoritesCookie();
            if (fromCookie.length > 0) {
                localStorage.setItem(this.FAVORITES_KEY, JSON.stringify(fromCookie));
                this.deleteCookie(this.COOKIE_NAME);
            }
            return fromCookie;
        } catch (error) {
            // localStorage unavailable (private mode etc.): use the cookie
            return this.readFavoritesCookie();
        }
    },

    readFavoritesCookie() {
        const cookieValue = this.getCookie(this.COOKIE_NAME);
        if (!cookieValue) return [];

        try {
            const favorites = JSON.parse(decodeURIComponent(cookieValue));
            return Array.isArray(favorites) ? favorites : [];
        } catch (error) {
            console.error('Error parsing favorites cookie:', error);
            return [];
        }
    },

    /**
     * Get one favorite
     * @param {string} stopId - Stop ID
     * @returns {object|undefined}
     */
    getFavorite(stopId) {
        return this.getFavorites().find(s => s.id === stopId);
    },

    /**
     * Name to show for a favorite (custom label or the stop name)
     * @param {object} favorite
     * @returns {string}
     */
    favoriteLabel(favorite) {
        return (favorite.label && favorite.label.trim()) || favorite.name;
    },

    /**
     * Change a favorite's custom name and line filter
     * @param {string} stopId - Stop ID
     * @param {object} changes - { label?: string, routeIds?: Array<string>, commute?: 'out'|'back'|'' }
     */
    updateFavorite(stopId, changes) {
        const favorites = this.getFavorites();
        const favorite = favorites.find(s => s.id === stopId);
        if (!favorite) return;

        if ('label' in changes) {
            const label = (changes.label || '').trim();
            // Same as the stop name = no custom label
            if (label && label !== favorite.name) favorite.label = label;
            else delete favorite.label;
        }
        if ('routeIds' in changes) {
            const routeIds = (changes.routeIds || []).map(String);
            if (routeIds.length > 0) favorite.routeIds = routeIds;
            else delete favorite.routeIds;
        }
        if ('commute' in changes) {
            const commute = changes.commute === 'out' || changes.commute === 'back' ? changes.commute : '';
            if (commute) {
                // Only one favorite per leg of the daily trip
                favorites.forEach(f => { if (f.commute === commute) delete f.commute; });
                favorite.commute = commute;
            } else {
                delete favorite.commute;
            }
        }

        this.saveFavorites(favorites);
    },

    /**
     * Lines pinned to "Acesso rápido"
     * @returns {Array<string>} - Route IDs
     */
    getPinnedLines() {
        try {
            const ids = JSON.parse(localStorage.getItem(this.PINNED_LINES_KEY));
            return Array.isArray(ids) ? ids.map(String) : [];
        } catch (error) {
            return [];
        }
    },

    isLinePinned(routeId) {
        return this.getPinnedLines().includes(String(routeId));
    },

    /**
     * Pin or unpin a line
     * @param {string} routeId
     * @returns {boolean} - New pinned state
     */
    toggleLinePin(routeId) {
        const id = String(routeId);
        const ids = this.getPinnedLines();
        if (ids.includes(id)) {
            this.savePinnedLines(ids.filter(x => x !== id));
            return false;
        }
        if (ids.length >= this.MAX_PINNED_LINES) {
            alert(`Limite de ${this.MAX_PINNED_LINES} linhas fixadas atingido.`);
            return false;
        }
        ids.push(id);
        return this.savePinnedLines(ids);
    },

    savePinnedLines(ids) {
        try {
            localStorage.setItem(this.PINNED_LINES_KEY, JSON.stringify(ids));
            return true;
        } catch (error) {
            return false;
        }
    },

    /**
     * Point favorites at another stop ID (e.g. the merged stop of both road sides),
     * dropping duplicates. Saves only if something changed.
     * @param {Function} mapId - (stopId) => new stop ID
     */
    remapFavorites(mapId) {
        const favorites = this.getFavorites();
        const seen = new Set();
        const remapped = [];
        let changed = false;

        favorites.forEach(fav => {
            const id = mapId(fav.id) || fav.id;
            if (id !== fav.id) changed = true;
            if (seen.has(id)) {
                changed = true;
                return;
            }
            seen.add(id);
            remapped.push({ ...fav, id });
        });

        if (changed) this.saveFavorites(remapped);
    },

    /**
     * Move a favorite up (-1) or down (+1) in the list
     * @param {string} stopId - Stop ID
     * @param {number} delta - -1 or +1
     */
    moveFavorite(stopId, delta) {
        const favorites = this.getFavorites();
        const index = favorites.findIndex(s => s.id === stopId);
        const target = index + delta;
        if (index < 0 || target < 0 || target >= favorites.length) return;

        [favorites[index], favorites[target]] = [favorites[target], favorites[index]];
        this.saveFavorites(favorites);
    },

    /**
     * Check whether a stop is a favorite
     * @param {string} stopId - Stop ID
     * @returns {boolean}
     */
    isFavorite(stopId) {
        return this.getFavorites().some(s => s.id === stopId);
    },

    /**
     * Add a stop to favorites
     * @param {object} stop - Stop object {id, name, nameShort}
     * @returns {boolean} - False if the favorites limit was reached
     */
    addFavorite(stop) {
        const favorites = this.getFavorites();

        if (favorites.some(s => s.id === stop.id)) {
            return true;
        }

        if (favorites.length >= this.MAX_FAVORITES) {
            return false;
        }

        favorites.push({
            id: stop.id,
            name: stop.name,
            nameShort: stop.nameShort
        });

        this.saveFavorites(favorites);
        return true;
    },

    /**
     * Remove a stop from favorites
     * @param {string} stopId - Stop ID
     */
    removeFavorite(stopId) {
        const favorites = this.getFavorites().filter(s => s.id !== stopId);
        this.saveFavorites(favorites);
    },

    /**
     * Toggle a stop's favorite state
     * @param {object} stop - Stop object {id, name, nameShort}
     * @returns {boolean} - New favorite state
     */
    toggleFavorite(stop) {
        if (this.isFavorite(stop.id)) {
            this.removeFavorite(stop.id);
            return false;
        }

        if (!this.addFavorite(stop)) {
            alert(`Limite de ${this.MAX_FAVORITES} favoritos atingido.`);
            return false;
        }

        return true;
    },

    /**
     * Persist favorites array (localStorage, cookie if that's unavailable)
     * @param {Array} favorites - Array of favorite stop objects
     */
    saveFavorites(favorites) {
        try {
            localStorage.setItem(this.FAVORITES_KEY, JSON.stringify(favorites));
            return;
        } catch (error) {
            // localStorage unavailable: fall back to the cookie
        }

        if (favorites.length === 0) {
            this.deleteCookie(this.COOKIE_NAME);
            return;
        }

        this.setCookie(this.COOKIE_NAME, encodeURIComponent(JSON.stringify(favorites)), this.EXPIRY_DAYS);
    },

    /**
     * Delete everything the app saved in this browser: favorites, alerts and preferences
     */
    clearAll() {
        this.APP_KEYS.forEach(key => {
            try {
                localStorage.removeItem(key);
            } catch (error) {
                // Storage unavailable: nothing saved there
            }
        });
        this.deleteCookie(this.COOKIE_NAME);
        this.deleteCookie(this.LEGACY_COOKIE_NAME);
    },

    /**
     * Get armed arrival alerts
     * @returns {Array} - [{ id, stopId, stopName, routeId, routeShort, routeColor, minutes, createdAt }]
     */
    getAlerts() {
        try {
            const alerts = JSON.parse(localStorage.getItem(this.ALERTS_KEY));
            return Array.isArray(alerts) ? alerts : [];
        } catch (error) {
            // Storage unavailable (private mode etc.) or corrupt data
            return [];
        }
    },

    /**
     * Get the alert for a stop + line, if armed
     * @param {string} stopId - Stop ID
     * @param {string} routeId - Route ID
     * @returns {object|undefined}
     */
    getAlert(stopId, routeId) {
        return this.getAlerts().find(a => a.id === `${stopId}:${routeId}`);
    },

    /**
     * Add or replace an alert (one per stop + line)
     * @param {object} alert - Alert object (id = stopId:routeId)
     * @returns {boolean} - False if the alerts limit was reached
     */
    saveAlert(alert) {
        const alerts = this.getAlerts().filter(a => a.id !== alert.id);
        if (alerts.length >= this.MAX_ALERTS) {
            return false;
        }
        alerts.push(alert);
        return this.saveAlerts(alerts);
    },

    /**
     * Remove an alert
     * @param {string} alertId - Alert ID (stopId:routeId)
     */
    removeAlert(alertId) {
        this.saveAlerts(this.getAlerts().filter(a => a.id !== alertId));
    },

    /**
     * Saved line views of the Mapa tab
     * @returns {Array} - [{ id, name, routeIds }]
     */
    getMapViews() {
        try {
            const views = JSON.parse(localStorage.getItem(this.MAP_VIEWS_KEY));
            return Array.isArray(views) ? views : [];
        } catch (error) {
            return [];
        }
    },

    /**
     * Save a line view
     * @param {string} name - Name shown on the button
     * @param {Array<string>} routeIds - Lines in the view
     * @returns {boolean} - False if the limit was reached or storage is unavailable
     */
    saveMapView(name, routeIds) {
        const views = this.getMapViews();
        if (views.length >= this.MAX_MAP_VIEWS) return false;

        views.push({
            id: String(Date.now()),
            name: name.trim(),
            routeIds: routeIds.map(String)
        });
        return this.saveMapViews(views);
    },

    renameMapView(id, name) {
        const views = this.getMapViews();
        const view = views.find(v => v.id === id);
        if (!view || !name.trim()) return;
        view.name = name.trim();
        this.saveMapViews(views);
    },

    removeMapView(id) {
        this.saveMapViews(this.getMapViews().filter(v => v.id !== id));
    },

    saveMapViews(views) {
        try {
            localStorage.setItem(this.MAP_VIEWS_KEY, JSON.stringify(views));
            return true;
        } catch (error) {
            return false;
        }
    },

    clearAlerts() {
        this.saveAlerts([]);
    },

    /**
     * Persist alerts array to localStorage
     * @param {Array} alerts
     * @returns {boolean} - False if storage is unavailable
     */
    saveAlerts(alerts) {
        try {
            localStorage.setItem(this.ALERTS_KEY, JSON.stringify(alerts));
            return true;
        } catch (error) {
            return false;
        }
    },

    /**
     * Remove the old "recent stops" cookie from previous versions
     */
    clearLegacyData() {
        if (this.getCookie(this.LEGACY_COOKIE_NAME) !== null) {
            this.deleteCookie(this.LEGACY_COOKIE_NAME);
        }
    },

    /**
     * Set a cookie
     * @param {string} name - Cookie name
     * @param {string} value - Cookie value
     * @param {number} days - Days until expiry
     */
    setCookie(name, value, days) {
        const date = new Date();
        date.setTime(date.getTime() + (days * 24 * 60 * 60 * 1000));
        const expires = `expires=${date.toUTCString()}`;
        document.cookie = `${name}=${value};${expires};path=/;SameSite=Lax`;
    },

    /**
     * Get a cookie value
     * @param {string} name - Cookie name
     * @returns {string|null} - Cookie value or null if not found
     */
    getCookie(name) {
        const nameEQ = name + "=";
        const cookies = document.cookie.split(';');

        for (let i = 0; i < cookies.length; i++) {
            let cookie = cookies[i].trim();
            if (cookie.indexOf(nameEQ) === 0) {
                return cookie.substring(nameEQ.length, cookie.length);
            }
        }

        return null;
    },

    /**
     * Delete a cookie
     * @param {string} name - Cookie name
     */
    deleteCookie(name) {
        document.cookie = `${name}=;expires=Thu, 01 Jan 1970 00:00:00 UTC;path=/;`;
    }
};

// Make Storage available globally
window.Storage = Storage;
