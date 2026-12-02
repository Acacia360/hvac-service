const { ok, fail } = require('../utils/response');
const { Op } = require('sequelize');
const HVAC = require('../models/HVAC');
const HVACData = require('../models/HVACData');
const { getOrCreateClient, persistStates, unitErrorMessage } = require('../services/deviceRegistry.service');
const { syncStatesToDb, hvacFieldsForRow } = require('../services/hvacSync.service');
const { recordAction } = require('../services/hvacHistory.service');

/** GET /api/hvac/:ip — live-refreshes every group on the controller, persists it, then returns HVAC rooms for it */
async function getRoomsByController(req, res) {
    const ip = req.params.ip;

    try {
        const client = await getOrCreateClient(ip);
        const result = await client.refreshAll();
        await persistStates(ip, result.states, 'poll');
    } catch (err) {
        console.error(`[${ip}] Live refresh failed, serving last known DB state:`, err.message);
    }

    const rooms = await HVAC.findAll({ where: { hvac_controller_ip: ip }, order: [['hvac_group_id', 'ASC']] });
    if (rooms.length === 0) return fail(res, `No HVAC rooms found for controller ${ip}`, 404);
    ok(res, { ip, count: rooms.length, rooms });
}

/** GET /api/hvac/:ip/sync — fetch live unit states from the device and persist them into HVAC rows */
async function syncRoomsFromDevice(req, res) {
    const ip     = req.ip_;
    const states = req.client.getCachedStates();

    if (Object.keys(states).length === 0) {
        return fail(res, `No live unit data available yet for ${ip}`, 409);
    }

    const { updated, untracked } = await syncStatesToDb(ip, states);
    const rooms = await HVAC.findAll({ where: { hvac_controller_ip: ip }, order: [['hvac_group_id', 'ASC']] });

    ok(res, {
        ip,
        updatedCount: updated.length,
        untrackedGroups: untracked,
        count: rooms.length,
        rooms,
    });
}

/** POST /api/hvac/:hvacId/control — send a command to a room's unit and persist the resulting state.  */
async function controlRoom(req, res) {
    const room = req.room;
    let state;
    try {
        const client = await getOrCreateClient(room.hvac_controller_ip);
        state = await client.controlGroup(room.hvac_group_id, req.body);
    } catch (err) {
        console.error(`[${room.hvac_controller_ip}] Live control failed, applying command directly to stored state:`, err.message);
        state = {
            drive:        req.body.drive ?? room.hvac_status,
            mode:         req.body.mode ?? room.hvac_operation_mode,
            setTemp:      req.body.setTemp ?? room.hvac_temperature,
            setTempCool:  req.body.setTempCool ?? room.hvac_temperature_cool,
            setTempHeat:  req.body.setTempHeat ?? room.hvac_temperature_heat,
            fanSpeed:     req.body.fanSpeed ?? room.hvac_fan_speed,
            airDirection: req.body.airDirection ?? room.hvac_air_direction,
            inletTemp:    room.hvac_inlet_temperature,
            updatedAt:    new Date(),
        };
    }

    await room.update(hvacFieldsForRow(room, state));

    // The controller took the command but reports the unit in error, so it never reached the room.
    if (state.error === true) return fail(res, unitErrorMessage(room.hvac_id), 502);

    await recordAction(room, state, 'app');

    ok(res, { message: `Room ${room.hvac_id} updated`, room });
}

const toNumber = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/** One HVAC_Data row (or the live HVAC row) in the shape the stay timeline uses. */
const historyPoint = (row, unitIds, source) => ({
    hvac_id:     unitIds.get(row.hvac_id) ?? row.hvac_id,
    timestamp:   row.timestamp ?? row.update_at,
    drive:       row.hvac_status,
    mode:        row.hvac_operation_mode,
    setTemp:     toNumber(row.hvac_temperature),
    setTempCool: toNumber(row.hvac_temperature_cool),
    setTempHeat: toNumber(row.hvac_temperature_heat),
    inletTemp:   toNumber(row.hvac_inlet_temperature),
    source:      source ?? row.hvac_source,
});

/**
 * GET /api/hvac/room/:roomId/history?from&to — setpoint history for a platform room.
 * Returns every HVAC_Data row in [from, to] for the room's unit(s), plus the last row before
 * `from` (so the setpoint is known at the start of the window) and each unit's live state.
 */
async function getRoomHistory(req, res) {
    const roomId = Number(req.params.roomId);
    if (!Number.isInteger(roomId)) return fail(res, 'roomId must be an integer', 400);

    const to   = req.query.to ? new Date(req.query.to) : new Date();
    const from = req.query.from ? new Date(req.query.from) : new Date(to.getTime() - 48 * 3600 * 1000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
        return fail(res, 'from and to must be valid ISO dates with from <= to', 400);
    }

    const units = await HVAC.findAll({ where: { hvac_room_id: roomId }, order: [['id', 'ASC']] });
    if (units.length === 0) return ok(res, { roomId, units: [], current: [], history: [] });

    const unitIds = new Map(units.map((u) => [u.id, u.hvac_id]));
    const ids = [...unitIds.keys()];

    const [inRange, before] = await Promise.all([
        HVACData.findAll({
            where: { hvac_id: { [Op.in]: ids }, timestamp: { [Op.between]: [from, to] } },
            order: [['timestamp', 'ASC']],
        }),
        Promise.all(ids.map((id) => HVACData.findOne({
            where: { hvac_id: id, timestamp: { [Op.lt]: from } },
            order: [['timestamp', 'DESC']],
        }))),
    ]);

    const history = [...before.filter(Boolean), ...inRange].map((row) => historyPoint(row, unitIds));

    ok(res, {
        roomId,
        from: from.toISOString(),
        to: to.toISOString(),
        units: units.map((u) => ({ hvac_id: u.hvac_id, hvac_name: u.hvac_name, hvac_error: u.hvac_error ?? null })),
        current: units.map((u) => historyPoint(u, unitIds, 'current')),
        history,
    });
}

module.exports = { getRoomsByController, syncRoomsFromDevice, controlRoom, getRoomHistory };
