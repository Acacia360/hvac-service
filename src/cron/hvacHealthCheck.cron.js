/**
 * hvacHealthCheck.cron.js
 * Every 30 minutes, live-reads and persists every known HVAC controller, and
 * notifies (via notifications-service) when a controller is unreachable, rooms
 * can't be read, the controller reports units in error, or a DB write fails —
 * mirrors electrical-meter-service's data-logger cron.
 */

const cron = require('node-cron');
const { getKnownControllerIps, getOrCreateClient, persistStates } = require('../services/deviceRegistry.service');
const { reportControllerFailure, reportControllerRecovered } = require('../services/deviceHealth.service');

const MAX_LISTED_GROUPS = 10;

/** "Room 101 [5] (Timeout: Mnet), ..., +3 more" */
function listGroups(items, describe) {
    const listed = items.slice(0, MAX_LISTED_GROUPS).map(describe).join(', ');
    const more = items.length > MAX_LISTED_GROUPS ? `, +${items.length - MAX_LISTED_GROUPS} more` : '';
    return `${listed}${more}`;
}

/** "3/47 group(s) could not be read: Room 101 [5] (Timeout: Mnet), ..." */
function describeFailedGroups(failed, total) {
    return `${failed.length}/${total} group(s) could not be read: ${listGroups(failed, f => `${f.name} [${f.group}] (${f.error})`)}`;
}

/** "41/41 room(s) in error at the controller (unit not responding): 101 [1], 102 [2], ..." */
function describeErrorGroups(errored, total) {
    return `${errored.length}/${total} room(s) in error at the controller (unit not responding): ${listGroups(errored, s => `${s.name} [${s.group}]`)}`;
}

async function processController(ip) {
    // 1. Client must exist — first-ever connect may fail here.
    let client;
    try {
        client = await getOrCreateClient(ip);
    } catch (err) {
        console.error(`[HealthCheck] [${ip}] Device unreachable:`, err.message);
        await reportControllerFailure(ip, err.message, 'unreachable');
        return;
    }

    // 2. Client must be connected — same flag GET /api/devices shows as "connected".
    //    The client keeps reconnecting in the background on its own every 5s.
    if (!client.isConnected()) {
        const msg = 'Controller session is not connected (connected=false)';
        console.error(`[HealthCheck] [${ip}] ${msg}`);
        await reportControllerFailure(ip, msg, 'unreachable');
        return;
    }

    // 3. Live-read every group.
    let result;
    try {
        result = await client.refreshAll();
    } catch (err) {
        console.error(`[HealthCheck] [${ip}] Live read failed:`, err.message);
        await reportControllerFailure(ip, err.message, 'unreachable');
        return;
    }
    if (result.skipped) {
        console.warn(`[HealthCheck] [${ip}] Poll already in progress — skipping this cycle.`);
        return;
    }

    const total = client.getGroups().length;
    if (total === 0) {
        const msg = 'Controller is connected but reported no groups';
        console.error(`[HealthCheck] [${ip}] ${msg}`);
        await reportControllerFailure(ip, msg, 'group_read_error');
        return;
    }

    // 4. Persist only the groups read fresh this cycle (never stale cached values). Settings that
    //    changed without a push (e.g. while disconnected) are logged to HVAC_Data as "poll".
    try {
        await persistStates(ip, result.states, 'poll');
    } catch (err) {
        console.error(`[HealthCheck] [${ip}] DB write failed:`, err.message);
        await reportControllerFailure(ip, err.message, 'db_write_error');
        return;
    }

    // 5. Connected, but some rooms/groups could not be read.
    let healthy = true;
    if (result.failed.length > 0) {
        const msg = describeFailedGroups(result.failed, total);
        console.error(`[HealthCheck] [${ip}] ${msg}`);
        await reportControllerFailure(ip, msg, 'group_read_error');
        healthy = false;
    }

    // 6. Read fine, but the controller flags units as in error (ErrorSign=ON, "?" in its web UI) —
    //    e.g. lost power or M-NET communication. The values read for those rooms are placeholders.
    const errored = Object.values(result.states).filter(s => s.error === true);
    if (errored.length > 0) {
        const msg = describeErrorGroups(errored, total);
        console.error(`[HealthCheck] [${ip}] ${msg}`);
        await reportControllerFailure(ip, msg, 'unit_error');
        healthy = false;
    }

    if (healthy) await reportControllerRecovered(ip);
}

async function runHealthCheck() {
    const startTime = new Date();
    console.log(`[HealthCheck] [${startTime.toISOString()}] Starting HVAC health check...`);

    const ips = await getKnownControllerIps();
    console.log(`[HealthCheck] Checking ${ips.length} known controller(s)...`);

    for (const ip of ips) {
        await processController(ip);
    }

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log(`[HealthCheck] Finished in ${elapsed}s.`);
}

const CRON_SCHEDULE = '*/30 * * * *';

function startHvacHealthCheckCron() {
    cron.schedule(CRON_SCHEDULE, runHealthCheck);
    console.log(`[HealthCheck] HVAC health-check cron scheduled (${CRON_SCHEDULE}).`);
}

module.exports = { startHvacHealthCheckCron };
