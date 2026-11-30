/**
 * hvacHistory.service.js
 * Writes an HVAC_Data history row whenever a room's settings change — from the control API
 * ("app"), at the building ("onsite", pushed by the AE-200E) or found by a live read ("poll").
 */

const HVACData = require('../models/HVACData');

/** Prefer the value carried by `state`; fall back to the HVAC row (a pushed state may be partial). */
function pick(state, key, row, column) {
    return state[key] !== undefined ? state[key] : row[column];
}

/** Records one history row for a known HVAC row. source: "app" | "onsite" | "poll". */
async function recordAction(hvacRow, state, source = 'app') {
    return HVACData.create({
        hvac_id:                hvacRow.id,
        hvac_property_id:       hvacRow.hvac_property_id,
        hvac_room_id:           hvacRow.hvac_room_id,
        hvac_status:            pick(state, 'drive',        hvacRow, 'hvac_status') || 'OFF',
        hvac_operation_mode:    pick(state, 'mode',         hvacRow, 'hvac_operation_mode'),
        hvac_temperature:       pick(state, 'setTemp',      hvacRow, 'hvac_temperature'),
        hvac_temperature_cool:  pick(state, 'setTempCool',  hvacRow, 'hvac_temperature_cool'),
        hvac_temperature_heat:  pick(state, 'setTempHeat',  hvacRow, 'hvac_temperature_heat'),
        hvac_fan_speed:         pick(state, 'fanSpeed',     hvacRow, 'hvac_fan_speed'),
        hvac_air_direction:     pick(state, 'airDirection', hvacRow, 'hvac_air_direction'),
        hvac_inlet_temperature: pick(state, 'inletTemp',    hvacRow, 'hvac_inlet_temperature'),
        hvac_controller_ip:     hvacRow.hvac_controller_ip,
        hvac_source:            source,
        timestamp:              state.updatedAt || new Date(),
    });
}

module.exports = { recordAction };
