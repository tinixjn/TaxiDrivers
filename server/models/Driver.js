const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Driver = sequelize.define('Driver', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  fullName: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  phone: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true,
  },
  carModel: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  carNumber: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true,
  },
  carClass: {
    type: DataTypes.ENUM('economy', 'standard', 'business'),
    defaultValue: 'standard',
  },
  rating: {
    type: DataTypes.FLOAT,
    defaultValue: 5.0,
    validate: {
      min: 1.0,
      max: 5.0,
    },
  },
  status: {
    type: DataTypes.ENUM('available', 'busy', 'offline'),
    defaultValue: 'offline',
  },
  lat: {
    type: DataTypes.FLOAT,
    allowNull: true,
    defaultValue: null,
  },
  lng: {
    type: DataTypes.FLOAT,
    allowNull: true,
    defaultValue: null,
  },
  locationSource: {
    type: DataTypes.STRING,
    defaultValue: 'real',
  },
  lastLocationAt: {
    type: DataTypes.DATE,
    allowNull: true,
  },
});

module.exports = Driver;