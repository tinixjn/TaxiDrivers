const { Op } = require('sequelize');
const Driver = require('../models/Driver');
const Order = require('../models/Order');
const { normalizePhone, sendSms } = require('../utils/smsService');

const MAX_WAIT_BEFORE_NO_SHOW_MS = 3 * 60 * 1000;

exports.sendOrderSmsToDriver = async (req, res) => {
  try {
    const { orderId, driverId, customText } = req.body || {};
    const order = orderId ? await Order.findByPk(orderId) : null;

    if (orderId && !order && !customText) {
      return res.status(404).json({ message: 'Замовлення не знайдено' });
    }

    const targetDriverId = driverId || order?.driverId;
    const driver = targetDriverId ? await Driver.findByPk(targetDriverId) : null;
    if (!driver || !driver.phone) {
      return res.status(400).json({ message: 'У водія не вказано номер телефону' });
    }

    const text =
      customText ||
      (order
        ? `Замовлення #${order.id}: ${order.pickupAddress} -> ${order.dropoffAddress}, ${order.price} грн. Відповідь: "+" або "-"`
        : '');

    const result = await sendSms(driver.phone, text);
    return res.json({
      message: 'SMS оброблено',
      delivery: result,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Помилка відправки SMS' });
  }
};

exports.handleIncomingSms = async (req, res) => {
  try {
    const rawFrom = req.body?.From || req.body?.from || req.body?.phone || '';
    const rawBody = req.body?.Body || req.body?.body || req.body?.text || req.body?.message || '';

    const senderDigits = normalizePhone(rawFrom);
    const replyText = String(rawBody).trim();
    const replyChar = replyText.startsWith('+') ? '+' : replyText.startsWith('-') ? '-' : '';

    if (!senderDigits || !replyChar) {
      return res.status(400).json({
        message: 'Очікується номер відправника та відповідь "+" або "-"',
      });
    }

    const allDrivers = await Driver.findAll();
    const driver = allDrivers.find((d) => {
      const dDigits = normalizePhone(d.phone);
      return (
        dDigits === senderDigits ||
        dDigits.endsWith(senderDigits.slice(-9)) ||
        senderDigits.endsWith(dDigits.slice(-9))
      );
    });

    if (!driver) {
      return res.status(404).json({ message: 'Водія з таким номером телефону не знайдено' });
    }

    const order = await Order.findOne({
      where: {
        driverId: driver.id,
        status: { [Op.in]: ['active', 'pending'] },
      },
      order: [['updatedAt', 'DESC']],
    });

    if (!order) {
      return res.status(404).json({ message: 'Активного або очікуючого замовлення для водія немає' });
    }
    
    const fullOrder = await Order.findByPk(order.id);

    if (replyChar === '+') {
      return res.json({
        message: 'Отримано підтвердження "+" від водія',
        alertType: 'driver_accepted',
        orderId: order.id,
        driverId: driver.id,
        driverName: driver.fullName,
        pickupAddress: order.pickupAddress,
        dropoffAddress: order.dropoffAddress,
        action: 'accepted_or_boarded',
        orderStatus: fullOrder.status,
        driverStatus: 'busy',
      });
    }

    if (replyChar === '-') {
      return res.json({
        message: 'Отримано відмову "-" водія від прийняття замовлення та подачі на точку',
        alertType: 'driver_rejected',
        orderId: order.id,
        rejectedDriverId: driver.id,
        driverName: driver.fullName,
        pickupAddress: order.pickupAddress,
        dropoffAddress: order.dropoffAddress,
        action: 'candidate_rejected',
        orderStatus: fullOrder.status, // 'pending'
        driverStatus: 'available',
      });
    }
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Помилка обробки вхідного SMS' });
  }
};