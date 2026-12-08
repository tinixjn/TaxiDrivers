const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const Driver = require('./Driver');

const Order = sequelize.define('Order', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  clientPhone: {
    type: DataTypes.STRING,
    allowNull: true,
  },
  pickupAddress: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  dropoffAddress: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  pickupLat: {
    type: DataTypes.FLOAT,
    allowNull: false,
    defaultValue: 50.4547,
  },
  pickupLng: {
    type: DataTypes.FLOAT,
    allowNull: false,
    defaultValue: 30.5238,
  },
  tariff: {
    type: DataTypes.ENUM('economy', 'standard', 'business'),
    defaultValue: 'standard',
  },
  distanceKm: {
    type: DataTypes.FLOAT,
    allowNull: false,
    defaultValue: 5.0,
  },
  price: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false,
  },
  status: {
    type: DataTypes.ENUM('pending', 'active', 'completed', 'cancelled'),
    defaultValue: 'pending',
  },
});

// Зв'язок: один водій може виконати багато замовлень
Driver.hasMany(Order, { foreignKey: 'driverId' });
Order.belongsTo(Driver, { foreignKey: 'driverId' });

module.exports = Order;