const { Op } = require('sequelize');
const Driver = require('../models/Driver');
const Order = require('../models/Order');
const { findBestDriver } = require('../utils/driverMatcher');

const GPS_FRESH_WINDOW_MS = 3 * 60 * 1000;

function isDemoDriver(driver) {
  const id = Number(driver?.id);
  return id === 1 || id === 2;
}

function hasFreshGps(driver) {
  if (!driver) return false;
  if (isDemoDriver(driver)) return true;

  const lat = Number(driver.lat);
  const lng = Number(driver.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) {
    return false;
  }

  if (!driver.lastLocationAt) return false;
  const lastMs = new Date(driver.lastLocationAt).getTime();
  if (!Number.isFinite(lastMs)) return false;

  return Date.now() - lastMs <= GPS_FRESH_WINDOW_MS;
}

function normalizeDriverForClient(driverInstance) {
  const plain = driverInstance.toJSON ? driverInstance.toJSON() : { ...driverInstance };
  if (isDemoDriver(plain)) {
    return {
      ...plain,
      locationSource: 'demo',
      onShift: plain.status !== 'offline',
      shiftStatus:
        plain.status === 'offline'
          ? 'off_today'
          : plain.status === 'busy'
          ? 'busy'
          : 'available',
    };
  }

  const fresh = hasFreshGps(plain);
  if (!fresh) {
    return {
      ...plain,
      lat: null,
      lng: null,
      locationSource: 'real',
      gpsActive: false,
      onShift: false,
      shiftStatus: 'off_today',
      status: plain.status === 'busy' ? 'busy' : 'offline',
    };
  }

  return {
    ...plain,
    locationSource: 'real',
    gpsActive: true,
    onShift: true,
    shiftStatus: plain.status === 'busy' ? 'busy' : 'available',
    status: plain.status === 'busy' ? 'busy' : 'available',
  };
}

// Отримати список усіх водіїв
exports.getAllDrivers = async (req, res) => {
  try {
    const drivers = await Driver.findAll({ order: [['id', 'ASC']] });
    res.json(drivers.map(normalizeDriverForClient));
  } catch (error) {
    res.status(500).json({ message: 'Помилка отримання списку водіїв' });
  }
};

// Додати нового водія (модальне вікно "+ ДОДАТИ ВОДІЯ")
exports.addDriver = async (req, res) => {
  try {
    const { fullName, phone, carModel, carNumber, carClass } = req.body;
    const newDriver = await Driver.create({
      fullName,
      phone,
      carModel,
      carNumber,
      carClass: carClass || 'standard',
      status: 'offline',
      lat: null,
      lng: null,
      locationSource: 'real',
      lastLocationAt: null,
    });
    res.status(201).json({
      message: 'Водія успішно додано',
      driver: normalizeDriverForClient(newDriver),
    });
  } catch (error) {
    res.status(400).json({
      message: 'Помилка додавання водія. Перевірте унікальність телефону або номера авто',
    });
  }
};

// Створити заявку та підібрати кандидата-водія для підтвердження
exports.createOrder = async (req, res) => {
  try {
    const { pickupAddress, dropoffAddress, pickupLat, pickupLng, tariff, distanceKm } = req.body;

    const rates = {
      economy: { base: 45, perKm: 12 },
      standard: { base: 60, perKm: 15 },
      business: { base: 90, perKm: 22 },
    };
    const selectedTariff = tariff || 'standard';
    const selectedRate = rates[selectedTariff] || rates.standard;
    const dist = Number(distanceKm) || 5.0;
    const price = (selectedRate.base + dist * selectedRate.perKm).toFixed(2);

    const lat = Number(pickupLat) || 50.4547;
    const lng = Number(pickupLng) || 30.5238;

    const rawAvailableDrivers = await Driver.findAll({
      where: { status: 'available', carClass: selectedTariff },
    });

    const availableDrivers = rawAvailableDrivers
      .map(normalizeDriverForClient)
      .filter((d) => d.onShift && Number.isFinite(Number(d.lat)) && Number.isFinite(Number(d.lng)));

    const matchResult = findBestDriver(availableDrivers, lat, lng);

    if (!matchResult) {
      return res.status(404).json({
        message: 'Вільні автомобілі за вашим запитом відсутні',
      });
    }

    const order = await Order.create({
      pickupAddress,
      dropoffAddress,
      pickupLat: lat,
      pickupLng: lng,
      tariff: selectedTariff,
      distanceKm: dist,
      price,
      status: 'pending',
      driverId: null,
    });

    res.status(201).json({
      message: 'Кандидата-водія підібрано, очікується підтвердження',
      order,
      matchedDriver: matchResult,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Помилка при створенні замовлення' });
  }
};

exports.updateDriver = async (req, res) => {
  try {
    const driver = await Driver.findByPk(req.params.id);
    if (!driver) return res.status(404).json({ message: 'Водія не знайдено' });
    const { fullName, phone, carModel, carNumber, carClass, status } = req.body;
    await driver.update({
      ...(fullName ? { fullName } : {}),
      ...(phone ? { phone } : {}),
      ...(carModel ? { carModel } : {}),
      ...(carNumber ? { carNumber } : {}),
      ...(carClass ? { carClass } : {}),
      ...(status ? { status } : {}),
    });
    res.json({ message: 'Дані водія оновлено', driver: normalizeDriverForClient(driver) });
  } catch (error) {
    res.status(400).json({ message: 'Помилка оновлення: перевірте унікальність телефону та номера авто' });
  }
};

// Підтвердити призначення водія по заявці
exports.confirmDriver = async (req, res) => {
  try {
    const { id } = req.params;
    const { driverId } = req.body;

    const order = await Order.findByPk(id);
    if (!order) {
      return res.status(404).json({ message: 'Замовлення не знайдено' });
    }

    const driver = await Driver.findByPk(driverId);
    const normalizedDriver = driver ? normalizeDriverForClient(driver) : null;
    if (!driver || !normalizedDriver?.onShift || driver.status !== 'available') {
      return res.status(400).json({ message: 'Обраний водій недоступний або не на зміні' });
    }

    await order.update({
      driverId: driver.id,
      status: 'active',
    });

    await driver.update({ status: 'busy' });
    const { sendSms } = require('../utils/smsService');
    if (driver.phone) {
      const smsResult = await sendSms(
        driver.phone,
        `Замовлення #${order.id}: подача ${order.pickupAddress} -> ${order.dropoffAddress}, ${order.price} грн. Відповідайте "+" або "-".`
      );
      console.log('ConfirmDriver SMS result:', smsResult);
    }

    // await driver.update({ status: 'busy' });
    // const { sendSms } = require('../utils/smsService');
    // if (driver.phone) {
    //   await sendSms(
    //     driver.phone,
    //     `Замовлення #${order.id}: подача ${order.pickupAddress} -> ${order.dropoffAddress}, ${order.price} грн. Відповідайте "+" або "-".`
    //   );
    // }

    const updatedOrder = await Order.findByPk(id, {
      include: [{ model: Driver, attributes: ['id', 'fullName', 'carModel', 'carNumber', 'rating'] }],
    });

    res.json({
      message: 'Призначення водія підтверджено, замовлення переведено в активні',
      order: updatedOrder,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Помилка підтвердження водія' });
  }
};

// Підібрати наступного вільного водія при відхиленні поточного кандидата
exports.nextCandidate = async (req, res) => {
  try {
    const { id } = req.params;
    const { rejectedDriverIds = [] } = req.body || {};

    const order = await Order.findByPk(id);
    if (!order) {
      return res.status(404).json({ message: 'Замовлення не знайдено' });
    }

    const excludedIds = Array.isArray(rejectedDriverIds)
      ? rejectedDriverIds.map((x) => Number(x)).filter(Boolean)
      : [];

    const whereClause = {
      status: 'available',
      carClass: order.tariff || 'standard',
    };

    if (excludedIds.length > 0) {
      whereClause.id = { [Op.notIn]: excludedIds };
    }

    const rawCandidates = await Driver.findAll({ where: whereClause });
    const candidates = rawCandidates
      .map(normalizeDriverForClient)
      .filter((d) => d.onShift && Number.isFinite(Number(d.lat)) && Number.isFinite(Number(d.lng)));

    const matchResult = findBestDriver(candidates, order.pickupLat, order.pickupLng);

    if (!matchResult) {
      return res.status(404).json({
        message: 'Вільні автомобілі за вашим запитом відсутні',
        matchedDriver: null,
      });
    }

    res.json({
      message: 'Підібрано наступного кандидата-водія',
      order,
      matchedDriver: matchResult,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Помилка повторного підбору водія' });
  }
};

// Завершити замовлення та звільнити водія
exports.completeOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const order = await Order.findByPk(id);
    if (!order) return res.status(404).json({ message: 'Замовлення не знайдено' });

    await order.update({ status: 'completed' });

    if (order.driverId) {
      const driver = await Driver.findByPk(order.driverId);
      if (driver) {
        const nextStatus = isDemoDriver(driver) || hasFreshGps(driver) ? 'available' : 'offline';
        await driver.update({ status: nextStatus });
      }
    }

    res.json({ message: 'Поїздку успішно завершено', order });
  } catch (error) {
    res.status(500).json({ message: 'Помилка завершення замовлення' });
  }
};

// Отримати журнал усіх заявок
exports.getAllOrders = async (req, res) => {
  try {
    const orders = await Order.findAll({
      include: [{ model: Driver, attributes: ['fullName', 'carModel', 'carNumber'] }],
      order: [['createdAt', 'DESC']],
    });
    res.json(orders);
  } catch (error) {
    res.status(500).json({ message: 'Помилка завантаження журналу заявок' });
  }
};

// Скасувати замовлення та звільнити водія
exports.cancelOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const order = await Order.findByPk(id);
    if (!order) {
      return res.status(404).json({ message: 'Замовлення не знайдено' });
    }

    const previousDriverId = order.driverId;

    await order.update({
      status: 'cancelled',
      driverId: null,
    });

    if (previousDriverId) {
      const driver = await Driver.findByPk(previousDriverId);
      if (driver) {
        const nextStatus = isDemoDriver(driver) || hasFreshGps(driver) ? 'available' : 'offline';
        await driver.update({ status: nextStatus });
      }
    }

    res.json({ message: 'Замовлення скасовано, водія звільнено', order });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Помилка скасування замовлення' });
  }
};

exports.updateDriverLocation = async (req, res) => {
  try {
    if (req.body?._type && req.body._type !== 'location') {
      return res.status(200).json([]);
    }

    const driver = await Driver.findByPk(req.params.id);
    if (!driver) {
      return res.status(404).json({ message: 'Водія не знайдено' });
    }

    const lat = Number(req.body.lat);
    const lng = Number(req.body.lng ?? req.body.lon);

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({ message: 'Некоректні координати' });
    }

    const activeOrder = await Order.findOne({
      where: {
        driverId: driver.id,
        status: 'active',
      },
    });

    const nextStatus = activeOrder ? 'busy' : 'available';

    await driver.update({
      lat,
      lng,
      status: nextStatus,
      lastLocationAt: new Date(),
    });

    if (req.body?._type === 'location') {
      return res.status(200).json([]);
    }

    res.status(200).json({
      message: 'Геолокацію оновлено',
      driver: normalizeDriverForClient(driver),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Помилка оновлення геолокації' });
  }
};
// Отримати поточний стан трафіку для точки/маршруту
exports.getTrafficStatus = async (req, res) => {
  try {
    const distanceKm = Number(req.query.distanceKm) || 3;
    const baseDurationMin = Number(req.query.baseDurationMin) || 6;
    const now = new Date();
    const hour = now.getHours() + now.getMinutes() / 60;

    let multiplier = 1.0;
    let level = 'free';
    let label = 'Вільний рух (без заторів)';

    if (hour >= 7.5 && hour <= 9.5) {
      multiplier = distanceKm > 2 ? 1.35 : 1.15;
      level = 'congested';
      label = 'Ранкова завантаженість доріг';
    } else if (hour >= 17.0 && hour <= 19.5) {
      multiplier = distanceKm > 2 ? 1.4 : 1.2;
      level = 'congested';
      label = 'Вечірня завантаженість доріг';
    } else if ((hour > 9.5 && hour < 17.0) || (hour > 19.5 && hour <= 22.0)) {
      multiplier = 1.1;
      level = 'moderate';
      label = 'Помірний рух';
    }

    const adjustedDurationMin = Math.max(
      1,
      Number((baseDurationMin * multiplier).toFixed(1))
    );

    res.json({
      level,
      multiplier,
      label,
      adjustedDurationMin,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Помилка отримання даних про трафік' });
  }
};