const { Op } = require('sequelize');

function normalizePhone(phone = '') {
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('0')) {
    return `38${digits}`;
  }
  return digits;
}

async function applySimulatedDriverReply(toPhone, replyChar) {
  
  const Driver = require('../models/Driver');
  const Order = require('../models/Order');
  const senderDigits = normalizePhone(toPhone);
  const allDrivers = await Driver.findAll();
  const driver = allDrivers.find((d) => {
    const dDigits = normalizePhone(d.phone);
    return (
      dDigits === senderDigits ||
      dDigits.endsWith(senderDigits.slice(-9)) ||
      senderDigits.endsWith(dDigits.slice(-9))
    );
  });

  if (!driver) return null;

  const order = await Order.findOne({
    where: {
      driverId: driver.id,
      status: { [Op.in]: ['active', 'pending'] },
    },
    order: [['updatedAt', 'DESC']],
  });

  if (!order) return null;

  if (replyChar === '+') {
    await order.update({ status: 'active' });
    await driver.update({ status: 'busy' });
    return { simulatedReply: '+', orderId: order.id, driverId: driver.id, driverStatus: 'busy' };
  }

  await order.update({ driverId: null, status: 'pending' });
  await driver.update({ status: 'available' });
  return { simulatedReply: '-', orderId: order.id, driverId: driver.id, driverStatus: 'available' };
}

let realSmsUsed = false;

async function sendSms(toPhone, message) {
  const cleanPhone = normalizePhone(toPhone);
  if (!cleanPhone || !message) {
    return { ok: false, provider: 'none', error: 'Відсутній номер телефону або текст SMS' };
  }

  const useRealOnce = process.env.SMS_REAL_TEST_ONCE === 'true' && !realSmsUsed;
  const apiUrl = process.env.SMS_API_URL || 'https://sms-fly.ua/api/v2/api.php';
  const apiKey = process.env.SMS_API_KEY;
  const senderName = process.env.SMS_SENDER || 'InfoCenter';

  if (useRealOnce && apiUrl && apiKey && process.env.SMS_DRY_RUN !== 'true') {
    realSmsUsed = true;
    try {
      const payload = {
        auth: { key: apiKey },
        action: 'SENDMESSAGE',
        data: {
          recipient: cleanPhone,
          channels: ['sms'],
          sms: {
            source: senderName,
            text: message,
          },
        },
      };

      const resp = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data.success === 0 || data.error) {
        console.error('[SMS-FLY ERROR]:', data);
        return {
          ok: false,
          provider: 'sms-fly',
          error: data.error?.description || data.message || `HTTP ${resp.status}`,
          raw: data,
        };
      }

      console.log('[SMS-FLY REAL TEST OK]:', data);
      return { ok: true, provider: 'sms-fly', data };
    } catch (err) {
      console.error('[SMS-FLY NETWORK ERROR]:', err.message);
      return { ok: false, provider: 'sms-fly', error: err.message };
    }
  }

  const replyChar = Math.random() < 0.95 ? '+' : '-';
  const simResult =
    process.env.SMS_SIMULATE_REPLY === 'false'
      ? null
      : await applySimulatedDriverReply(cleanPhone, replyChar);

  console.log(
    `[SMS SIMULATED -> ${cleanPhone}]: ${message} | Driver auto-reply: "${replyChar}"`,
    simResult || ''
  );

  return {
    ok: true,
    provider: 'simulated_95_plus',
    phone: cleanPhone,
    message,
    simulatedReply: replyChar,
    simResult,
  };
}

module.exports = {
  normalizePhone,
  sendSms,
};