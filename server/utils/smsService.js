function normalizePhone(phone = '') {
  return String(phone).replace(/\D/g, '');
}

async function sendSms(toPhone, message) {
  const cleanPhone = normalizePhone(toPhone);
  if (!cleanPhone || !message) {
    return { ok: false, provider: 'none', error: 'Відсутній номер телефону або текст SMS' };
  }

  // Варіант 1: Twilio (якщо задані облікові дані)
  if (
    process.env.TWILIO_ACCOUNT_SID &&
    process.env.TWILIO_AUTH_TOKEN &&
    process.env.TWILIO_FROM_NUMBER
  ) {
    try {
      const url = `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`;
      const auth = Buffer.from(
        `${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`
      ).toString('base64');

      const params = new URLSearchParams({
        To: `+${cleanPhone}`,
        From: process.env.TWILIO_FROM_NUMBER,
        Body: message,
      });

      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      });

      const data = await resp.json();
      if (!resp.ok) {
        return { ok: false, provider: 'twilio', error: data.message || 'Помилка Twilio' };
      }
      return { ok: true, provider: 'twilio', sid: data.sid };
    } catch (err) {
      return { ok: false, provider: 'twilio', error: err.message };
    }
  }

  // Варіант 2: Універсальний HTTP SMS-шлюз (якщо задано SMS_API_URL та SMS_API_KEY)
  if (process.env.SMS_API_URL && process.env.SMS_API_KEY) {
    try {
      const resp = await fetch(process.env.SMS_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.SMS_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to: `+${cleanPhone}`,
          sender: process.env.SMS_SENDER || 'TaxiDisp',
          text: message,
        }),
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return { ok: false, provider: 'custom_http', error: data.message || 'Помилка SMS-шлюзу' };
      }
      return { ok: true, provider: 'custom_http', data };
    } catch (err) {
      return { ok: false, provider: 'custom_http', error: err.message };
    }
  }

  // Резервний режим розробки/тестування без налаштованого шлюзу
  console.log(`[SMS -> +${cleanPhone}]: ${message}`);
  return { ok: true, provider: 'console_fallback' };
}

module.exports = {
  normalizePhone,
  sendSms,
};