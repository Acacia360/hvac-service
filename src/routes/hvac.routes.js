const express = require('express');
const authenticate = require('../middleware/authenticate');
const resolveDevice = require('../middleware/resolveDevice');
const resolveHvacRoom = require('../middleware/resolveHvacRoom');
const validateControlBody = require('../middleware/validateControlBody');
const { asyncRoute } = require('../utils/response');
const { getRoomsByController, syncRoomsFromDevice, controlRoom, getRoomHistory } = require('../controllers/hvac.controller');

const router = express.Router();

// Registered before /hvac/:ip so "room" is never read as a controller IP.
router.get('/hvac/room/:roomId/history', asyncRoute(getRoomHistory));
router.get('/hvac/:ip', asyncRoute(getRoomsByController));
router.get('/hvac/:ip/sync', resolveDevice, asyncRoute(syncRoomsFromDevice));
router.post('/hvac/:hvacId/control',resolveHvacRoom, validateControlBody, asyncRoute(controlRoom));

module.exports = router;
 