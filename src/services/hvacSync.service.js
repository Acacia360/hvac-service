/**
 * hvacSync.service.js
 * Maps a live AE200Client unit state onto HVAC row fields and persists it.
 */

const HVAC = require('../models/HVAC');
const { recordAction } = require('./hvacHistory.service');

/** Columns that count as a person/automation changing the room. Room temperature alone does not. */
const ACTION_FIELDS = [
    'hvac_status', 'hvac_operation_mode', 'hvac_temperature',
    'hvac_temperature_cool', 'hvac_temperature_heat', 'hvac_fan_speed', 'hvac_air_direction',
];

const isBlank = v => v === null || v === undefined || v === '';

/** "22" == "22.0" == 22; null == "" */
function sameValue(a, b) {
    if (isBlank(a) || isBlank(b)) return isBlank(a) && isBlank(b);
    const na = Number(a), nb = Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na === nb;
    return String(a) === String(b);
}

/** Action columns present in `fields` whose value differs from the stored row */
function changedActionFields(row, fields) {
    return ACTION_FIELDS.filter(col => fields[col] !== undefined && !sameValue(row[col], fields[col]));
}

/**
 * Only includes columns the state actually carries — a partial (notify-sourced) state must not null out fields it has no data for.
 * A unit the controller flags as in error (`state.error === true`) only sets hvac_error: its other
 * values are controller placeholders (e.g. OFF / FAN / 25.0), so the last real values are kept.
 */
function stateToHvacFields(state) {
    if (state.error === true) return { hvac_error: true };

    const fields = { update_at: state.updatedAt };
    if (state.error        === false)     fields.hvac_error             = false;
    if (state.drive        !== undefined) fields.hvac_status            = state.drive;
    if (state.mode         !== undefined) fields.hvac_operation_mode    = state.mode;
    if (state.setTemp      !== undefined) fields.hvac_temperature       = state.setTemp;
    if (state.setTempCool  !== undefined) fields.hvac_temperature_cool  = state.setTempCool;
    if (state.setTempHeat  !== undefined) fields.hvac_temperature_heat  = state.setTempHeat;
    if (state.fanSpeed     !== undefined) fields.hvac_fan_speed         = state.fanSpeed;
    if (state.airDirection !== undefined) fields.hvac_air_direction     = state.airDirection;
    if (state.inletTemp    !== undefined) fields.hvac_inlet_temperature = state.inletTemp;
    return fields;
}

/** stateToHvacFields plus hvac_error_since: set when the unit enters error, cleared when it leaves. */
function hvacFieldsForRow(row, state) {
    const fields = stateToHvacFields(state);
    if (fields.hvac_error === true && !row.hvac_error) fields.hvac_error_since = new Date();
    if (fields.hvac_error === false && row.hvac_error) fields.hvac_error_since = null;
    return fields;
}

/**
 * Persists live states into the matching HVAC rows for one controller.
 * With `source` ("onsite" | "poll"), a group whose settings changed versus the stored row also
 * gets an HVAC_Data history row. Without it, states are stored silently (e.g. the controller's
 * echo of a command the API already logged).
 */
async function syncStatesToDb(ip, states, { source } = {}) {
    const updated   = [];
    const untracked = [];
    const changed   = [];

    for (const [group, state] of Object.entries(states || {})) {
        const row = await HVAC.findOne({
            where: { hvac_controller_ip: ip, hvac_group_id: Number(group) },
        });
        if (!row) { untracked.push(Number(group)); continue; }

        const fields = hvacFieldsForRow(row, state);
        const diff   = source ? changedActionFields(row, fields) : [];

        if (fields.hvac_error !== undefined && fields.hvac_error !== row.hvac_error)
            console.warn(`[${ip}] ${row.hvac_id} (group ${group}) ${fields.hvac_error ? 'entered' : 'cleared'} controller error`);

        await row.update(fields);
        updated.push(Number(group));

        if (diff.length > 0) {
            // row now holds the merged state, so a partial push still yields a complete history row
            await recordAction(row, state, source);
            changed.push({ group: Number(group), hvac_id: row.hvac_id, fields: diff });
            console.log(`[${ip}] ${source} change on ${row.hvac_id} (group ${group}): ${diff.join(', ')}`);
        }
    }

    return { updated, untracked, changed };
}

module.exports = { stateToHvacFields, hvacFieldsForRow, syncStatesToDb, changedActionFields };
