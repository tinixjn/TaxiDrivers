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

    // Сценарій 1: водій надіслав "+"
    if (replyChar === '+') {
      await order.update({ status: 'active' });
      await driver.update({ status: 'busy' });

      return res.json({
        message: 'Отримано підтвердження "+" від водія',
        orderId: order.id,
        driverId: driver.id,
        action: 'accepted_or_boarded',
        orderStatus: order.status,
      });
    }

    // Сценарій 2: водій надіслав "-"
    if (replyChar === '-') {
      if (order.status === 'pending') {
        await order.update({ driverId: null, status: 'pending' });
        await driver.update({ status: 'available' });

        return res.json({
          message: 'Отримано відмову "-" від кандидата-водія',
          orderId: order.id,
          rejectedDriverId: driver.id,
          action: 'candidate_rejected',
        });
      }

      const elapsedSinceUpdateMs = order.updatedAt
        ? Date.now() - new Date(order.updatedAt).getTime()
        : 0;

      if (elapsedSinceUpdateMs > MAX_WAIT_BEFORE_NO_SHOW_MS) {
        return res.status(409).json({
          message:
            'Відмова через відсутність пасажира недоступна після 3 хвилин очікування на точці',
          orderId: order.id,
          action: 'no_show_rejected_over_3min',
        });
      }

      await order.update({ status: 'cancelled' });
      await driver.update({ status: 'available' });

      return res.json({
        message: 'Поїздку скасовано за відповіддю "-" водія (в межах 3 хв)',
        orderId: order.id,
        driverId: driver.id,
        action: 'trip_cancelled_no_show',
      });
    }
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Помилка обробки вхідного SMS' });
  }
};