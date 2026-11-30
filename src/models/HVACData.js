const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const HVACData = sequelize.define('HVACData', {
    hvac_data_id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
    },
    hvac_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
    },
    hvac_property_id: {
        type: DataTypes.STRING
    },
    hvac_room_id: {
        type: DataTypes.INTEGER,
        allowNull: true,
        defaultValue: null
    },
    hvac_status: {
        type: DataTypes.STRING,
        defaultValue: 'OFF',
        allowNull: false
    },
    hvac_operation_mode: {
        type: DataTypes.STRING
    },
    hvac_temperature: {
        type: DataTypes.STRING
    },
    hvac_temperature_cool: {
        type: DataTypes.STRING
    },
    hvac_temperature_heat: {
        type: DataTypes.STRING
    },
    hvac_fan_speed: {
        type: DataTypes.STRING
    },
    hvac_air_direction: {
        type: DataTypes.STRING
    },
    hvac_inlet_temperature: {
        type: DataTypes.STRING
    },
    hvac_controller_ip: {
        type: DataTypes.STRING
    },
    /** Where the change came from:
     *  app    — sent through this service's control API
     *  onsite — made at the building (wall remote, AE-200E screen or web UI), pushed by the controller
     *  poll   — found by a live read (health check / refresh) without a matching push */
    hvac_source: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: 'app',
    },
    timestamp: {
        type: DataTypes.DATE,
        defaultValue: DataTypes.NOW,
        allowNull: false,
    },

}, {
    timestamps: false,
    tableName: 'HVAC_Data',
});

module.exports = HVACData;