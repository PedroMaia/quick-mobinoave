/**
 * MAVE API Client
 * Wrapper for the MAVE bus tracking API endpoints
 * Base URL: https://mave.elevensystems.pt/api
 */

const MaveAPI = {
    baseURL: 'https://mave.elevensystems.pt/api',

    /**
     * Generic fetch wrapper with error handling
     * @param {string} endpoint - API endpoint path
     * @param {object} params - Query parameters
     * @returns {Promise<object>} - Parsed JSON response
     */
    async fetchAPI(endpoint, params = {}) {
        try {
            // Build URL with query parameters
            const url = new URL(this.baseURL + endpoint);
            Object.keys(params).forEach(key => {
                url.searchParams.append(key, params[key]);
            });

            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    'Accept': 'application/json',
                }
            });

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            const data = await response.json();
            return data;

        } catch (error) {
            // Check for CORS errors
            if (error.message.includes('Failed to fetch') || error.name === 'TypeError') {
                console.error('CORS ou erro de rede. Verifique a ligação à internet.');
                throw new Error('Não foi possível conectar ao servidor. Verifique sua conexão.');
            }

            console.error('API Error:', error);
            throw error;
        }
    },

    /**
     * Get all bus stops in the network (~2500 stops)
     * @returns {Promise<Array>} - Array of stop objects with id, name, nameShort, position
     */
    async getStops() {
        const stops = await this.fetchAPI('/stops');

        // Filter out stops without coordinates (known data quality issue)
        return stops.filter(stop => stop.position && stop.position.lat && stop.position.lon);
    },

    /**
     * Get routes serving a specific stop
     * @param {string} stopId - Stop ID
     * @returns {Promise<Array>} - Array of routes with journeys
     */
    async getStopRoutes(stopId) {
        const routes = await this.fetchAPI(`/stops/${stopId}/routes`, {
            shape: 'false',
            passengerInfo: 'true'
        });
        // Dev/localhost only: no lines left today, so simulate the ones that usually stop here
        if (Array.isArray(routes) && routes.length === 0 && window.Simulator && Simulator.active()) {
            return Simulator.stopRoutes(stopId);
        }
        return routes;
    },

    /**
     * Get all active routes in the network
     * @returns {Promise<Array>} - Array of route objects
     */
    async getRoutes() {
        const routes = await this.fetchAPI('/routes', {
            active: 'true',
            passengerInfo: 'true'
        });

        // Filter to only active routes (API returns inactive despite active=true)
        return routes.filter(route => route.isActive);
    },

    /**
     * Get the ordered stop IDs served by a route
     * @param {string} routeId - Route ID
     * @returns {Promise<Array<string>>} - Unique stop IDs in route order
     */
    async getRouteStops(routeId) {
        const route = await this.fetchAPI(`/routes/${routeId}`, {
            shape: 'false'
        });

        const stopIds = (route.stops || [])
            .filter(s => s.stage && s.stage.id)
            .map(s => s.stage.id);

        return [...new Set(stopIds)];
    },

    /**
     * Scheduled trips of a line on one day
     * @param {string} routeId - Route ID
     * @param {string} day - 'YYYY-MM-DD', or '' for today
     * @returns {Promise<Array>} - [{ id, startTime, endTime (seconds since midnight), direction, isActive }], earliest first
     */
    async getRouteJourneys(routeId, day = '') {
        const journeys = await this.fetchAPI(`/routes/${routeId}/journeys`, day ? { day } : {});
        return (Array.isArray(journeys) ? journeys : [])
            .filter(j => typeof j.startTime === 'number')
            .sort((a, b) => a.startTime - b.startTime);
    },

    /**
     * One trip of a line with its time at every stop
     * @param {string} routeId - Route ID
     * @param {string} journeyId - Journey ID (from getRouteJourneys)
     * @returns {Promise<object>} - { id, startTime, endTime, direction, isActive,
     *   circulations: [{ sequence, stage: { id, name }, departureTime, arrivalTime }] }
     */
    async getJourneyDetails(routeId, journeyId, withShape = false) {
        return await this.fetchAPI(`/routes/${routeId}/journeys/${journeyId}`,
            withShape ? {} : { shape: 'false' });
    },

    /**
     * A line with its overall shape and stops (stops of both directions, in no order)
     * @param {string} routeId - Route ID
     * @returns {Promise<object>} - { id, name, shape, stops: [{ stage: { id, name, position } }] }
     */
    async getRoute(routeId) {
        return await this.fetchAPI(`/routes/${routeId}`);
    },

    /**
     * Get live vehicle positions
     * @param {string} routeId - Optional: filter by route ID
     * @returns {Promise<Array>} - Array of vehicle location objects
     */
    async getLocations(routeId = null) {
        const params = { passengerInfo: 'true' };

        if (routeId) {
            params.routeId = routeId;
        }

        // Dev/localhost only: add simulated buses to the real ones (js/simulator.js)
        if (window.Simulator && Simulator.active()) {
            const [real, simulated] = await Promise.all([
                this.fetchAPI('/locations', params).catch(error => {
                    console.error('Real bus locations failed, showing only simulated buses:', error);
                    return [];
                }),
                Simulator.locations(routeId)
            ]);
            return [...(Array.isArray(real) ? real : []), ...simulated];
        }

        return await this.fetchAPI('/locations', params);
    },

    /**
     * Get detailed information for a specific vehicle
     * Includes route info and circulations with dueInMinutes
     * @param {string} vehicleId - Vehicle/entity ID
     * @returns {Promise<object>} - Vehicle details with journey and circulations
     */
    async getVehicleDetails(vehicleId) {
        if (String(vehicleId).startsWith('sim-') && window.Simulator) return Simulator.details(vehicleId);
        return await this.fetchAPI(`/locations/${vehicleId}`);
    },

    /**
     * Live buses of a line still heading to a stop, nearest first
     * (used by the stop page, the alerts and the bus map)
     * @param {string} routeId - Route ID
     * @param {string} stopId - Stop ID (matches circulations[].stage.id)
     * @returns {Promise<Array>} - [{ vehicleId, dueInMinutes, waiting, late, departsAt, position, shape, color, stopSequence, currentStopSequence }]
     *   waiting: bus still at the start of the line (dueInMinutes from the timetable); departsAt: its start time
     *   late: scheduled time at the stop is past but the bus hasn't reached it (dueInMinutes 0; lateBySeconds when known)
     */
    async getArrivals(routeId, stopId) {
        const result = await this.getArrivalsAtStops(routeId, [stopId]);
        const entry = result.get(String(stopId));
        return entry ? entry.arrivals : [];
    },

    PASSED_MAX_SECONDS: 30 * 60, // Buses that passed a stop are listed for 30 min

    /**
     * Same as getArrivals for several stops of one line (e.g. both sides of the road),
     * loading each bus's details only once. Also lists buses of the line that already
     * passed the stop (still on that trip, within the last 30 min).
     * @param {string} routeId - Route ID
     * @param {Array<string>} stopIds - Stop IDs
     * @returns {Promise<Map<string, { arrivals: Array, passed: Array }>>}
     *   arrivals: nearest first (see getArrivals)
     *   passed: [{ vehicleId, passedAt (scheduled, seconds since midnight), direction, position }], most recent first
     */
    async getArrivalsAtStops(routeId, stopIds) {
        const vehicles = await this.getLocations(routeId);

        const details = await Promise.all(
            vehicles.map(vehicle =>
                this.getVehicleDetails(vehicle.id).catch(error => {
                    console.error(`Error loading vehicle ${vehicle.id}:`, error);
                    return null;
                })
            )
        );

        const now = new Date();
        const nowSeconds = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();

        const result = new Map(stopIds.map(id => [String(id), { arrivals: [], passed: [] }]));
        details.forEach(vehicle => {
            if (!vehicle || !vehicle.journey || !vehicle.journey.circulations) return;

            result.forEach(({ arrivals, passed }, stopId) => {
                const circs = vehicle.journey.circulations.filter(c => c.stage && String(c.stage.id) === stopId);

                // dueInMinutes is only present on stops the bus hasn't reached yet
                const circ = circs.find(c => c.dueInMinutes !== undefined);

                // Late bus: once the scheduled time is gone the API drops dueInMinutes,
                // but the bus hasn't reached this stop yet. Keep it listed as "atrasado".
                const current = vehicle.currentStopSequence || 0;
                const ahead = !circ && typeof vehicle.currentStopSequence === 'number' && circs.find(c => typeof c.sequence === 'number' && c.sequence >= current);
                const atStart = vehicle.status === 'idleAt' && current <= 1;
                if (ahead && !atStart) {
                    const scheduled = typeof ahead.arrivalTime === 'number' ? ahead.arrivalTime
                        : typeof ahead.departureTime === 'number' ? ahead.departureTime : null;
                    arrivals.push({
                        vehicleId: vehicle.id,
                        dueInMinutes: 0,
                        waiting: false,
                        late: true,
                        lateBySeconds: scheduled !== null ? Math.max(0, nowSeconds - scheduled) : null,
                        departsAt: null,
                        position: vehicle.position,
                        shape: vehicle.journey.shape || null,
                        color: vehicle.route && vehicle.route.color,
                        stopSequence: ahead.sequence,
                        currentStopSequence: vehicle.currentStopSequence
                    });
                    return;
                }

                if (!circ) {
                    // Already passed on this trip: keep it for a while so the stop page can say so
                    const done = circs
                        .filter(c => c.sequence < vehicle.currentStopSequence && typeof c.departureTime === 'number')
                        .pop();
                    const ago = done ? nowSeconds - done.departureTime : -1;
                    if (done && ago >= 0 && ago <= this.PASSED_MAX_SECONDS) {
                        passed.push({
                            vehicleId: vehicle.id,
                            passedAt: done.departureTime,
                            direction: vehicle.journey.direction,
                            position: vehicle.position
                        });
                    }
                    return;
                }

                // A bus still waiting at the start of the line: the API's dueInMinutes is only the
                // travel time from there (it stays frozen until departure). Use the timetable instead.
                const journey = vehicle.journey;
                const notLeft = (typeof journey.startTime === 'number' && nowSeconds < journey.startTime) ||
                    (vehicle.status === 'idleAt' && (vehicle.currentStopSequence || 0) <= 1);
                let dueInMinutes = circ.dueInMinutes;
                let waiting = false;
                if (notLeft && typeof circ.departureTime === 'number') {
                    dueInMinutes = Math.max(circ.dueInMinutes, Math.ceil((circ.departureTime - nowSeconds) / 60));
                    waiting = true;
                }
                // Negative countdown = past its time but not here yet
                const late = !waiting && dueInMinutes < 0;
                dueInMinutes = Math.max(0, dueInMinutes);

                arrivals.push({
                    vehicleId: vehicle.id,
                    dueInMinutes,
                    waiting,
                    late,
                    departsAt: waiting && typeof journey.startTime === 'number' ? journey.startTime : null,
                    position: vehicle.position,
                    shape: vehicle.journey.shape || null,
                    color: vehicle.route && vehicle.route.color,
                    stopSequence: circ.sequence,
                    currentStopSequence: vehicle.currentStopSequence
                });
            });
        });

        result.forEach(({ arrivals, passed }) => {
            arrivals.sort((a, b) => a.dueInMinutes - b.dueInMinutes);
            passed.sort((a, b) => b.passedAt - a.passedAt);
        });
        return result;
    }
};

// Make API available globally
window.MaveAPI = MaveAPI;
