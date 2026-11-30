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

/** Only includes columns the state actually carries — a partial (notify-sourced) state must not null out fields it has no data for. */
function stateToHvacFields(state) {
    const fields = { update_at: state.updatedAt };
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

        const fields = stateToHvacFields(state);
        const diff   = source ? changedActionFields(row, fields) : [];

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

module.exports = { stateToHvacFields, syncStatesToDb, changedActionFields };
