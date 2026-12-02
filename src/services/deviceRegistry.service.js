/**
 * deviceRegistry.service.js
 * Owns the pool of connected AE200Client instances and device-level operations.
 */

const { AE200Client } = require('./ae200-client');
const HVAC = require('../models/HVAC');
const { syncStatesToDb, hvacFieldsForRow } = require('./hvacSync.service');
const { recordAction } = require('./hvacHistory.service');
const wsHub = require('./wsHub.service');

const AE200_USER    = process.env.AE200_USER     || 'administrator';
const AE200_PASS    = process.env.AE200_PASS     || 'admin';
const POLL_INTERVAL = Number(process.env.POLL_INTERVAL || 30);

// clients map: ip → AE200Client instance
const clients = {};

// Per-controller write queue: pushes can arrive back-to-back, and each sync reads the stored row
// to detect changes, so writes for one controller must not interleave.
const persistQueues = {};

/**
 * A unit in controller error carries placeholder values (OFF / FAN / 25.0) — send dashboards only
 * the error flag, so they keep showing the last real values, same as the DB.
 */
function forDashboard(states) {
    const out = {};
    for (const [group, s] of Object.entries(states)) {
        out[group] = s.error === true ? { group: s.group, name: s.name, error: true } : s;
    }
    return out;
}

/**
 * Store live states for one controller, push them to dashboards, and (with `source`) record
 * changed settings in HVAC_Data. Serialized per controller. Rejects if the DB write fails.
 */
function persistStates(ip, states, source) {
    if (!states || Object.keys(states).length === 0) return Promise.resolve({ updated: [], untracked: [], changed: [] });
    const run = () => {
        wsHub.broadcast(ip, forDashboard(states));
        return syncStatesToDb(ip, states, source ? { source } : {});
    };
    const result = (persistQueues[ip] || Promise.resolve()).then(run, run);
    persistQueues[ip] = result.catch(() => {});
    return result;
}

/**
 * Store the state returned by a command sent through the API and log it as an "app" action.
 * A unit in controller error only gets its error flag stored — the command did not reach it.
 */
async function persistCommandResult(ip, group, state) {
    const row = await HVAC.findOne({ where: { hvac_controller_ip: ip, hvac_group_id: Number(group) } });
    if (!row) return null;
    await row.update(hvacFieldsForRow(row, state));
    if (state.error !== true) await recordAction(row, state, 'app');
    return row;
}

/** Message for an API caller when the controller reports the unit in error after a command */
function unitErrorMessage(name) {
    return `Unit ${name} is in error at the controller (not responding) — command not applied`;
}

/** Handles states the client produces on its own (device pushes, or timer polling if enabled). */
function handleClientStates(ip, client, states, origin) {
    const logError = err => console.error(`[${ip}] Failed to sync ${origin} states to DB:`, err.message);

    if (origin !== 'notify') {
        persistStates(ip, states, 'poll').catch(logError);
        return;
    }

    // A push right after one of our own commands is the controller echoing it — the API already
    // logged that action, so store the state without a second history row. Everything else was
    // changed at the building.
    const echoes = {};
    const onsite = {};
    for (const [group, state] of Object.entries(states)) {
        (client.isRecentlyCommanded(group) ? echoes : onsite)[group] = state;
    }
    persistStates(ip, echoes).catch(logError);
    persistStates(ip, onsite, 'onsite').catch(logError);
}

function isValidIP(ip) {
    return /^(\d{1,3}\.){3}\d{1,3}$/.test(ip);
}

/** Distinct controller IPs already known from the HVACs table */
async function getKnownControllerIps() {
    const rows = await HVAC.findAll({
        attributes: ['hvac_controller_ip'],
        group: ['hvac_controller_ip'],
        raw: true,
    });
    return rows.map(r => r.hvac_controller_ip).filter(Boolean);
}

async function getOrCreateClient(ip) {
    if (clients[ip]) return clients[ip];

    if (!isValidIP(ip)) throw new Error(`Invalid IP address: "${ip}"`);

    console.log(`[API] New device requested: ${ip} — connecting...`);
    const client = new AE200Client(ip, AE200_USER, AE200_PASS);
    clients[ip] = client;

    // Attach before connecting: if the first connect fails, the client keeps retrying in the
    // background and must still push states once it reconnects.
    client.onStateUpdate = (states, origin) => {
        console.log(`[${ip}] State update (${origin}) — ${Object.keys(states).length} units`);
        handleClientStates(ip, client, states, origin);
    };

    await client.connect();
    // client.startPolling(POLL_INTERVAL);

    // Read every group once so the client knows each room's current mode — a push only carries
    // the attributes that changed, and the setpoint slot it uses depends on the mode.
    client.refreshAll()
        .then(r => persistStates(ip, r.states, 'poll'))
        .catch(err => console.error(`[${ip}] Initial read failed:`, err.message));

    console.log(`[${ip}] ✅ Connected and ready`);
    return client;
}

function getAllClients() {
    return clients;
}

async function controlAll(client, params) {
    const results = [];
    for (const g of client.getGroups()) {
        try {
            const state = await client.controlGroup(g.group, params);
            await persistCommandResult(client.ip, g.group, state);

            if (state.error === true) results.push({ group: g.group, name: g.name, success: false, error: unitErrorMessage(g.name) });
            else results.push({ group: g.group, name: g.name, success: true, unit: state });
        } catch (err) {
            results.push({ group: g.group, name: g.name, success: false, error: err.message });
        }
    }
    return results;
}

function disconnectAll() {
    Object.values(clients).forEach(c => c.disconnect());
}

module.exports = {
    isValidIP,
    getOrCreateClient,
    getAllClients,
    getKnownControllerIps,
    persistStates,
    persistCommandResult,
    unitErrorMessage,
    controlAll,
    disconnectAll,
};
