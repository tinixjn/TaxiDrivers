function normalizePhone(phone = '') {
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('0')) {
    return `38${digits}`;
  }
  return digits;
}

async function sendSms(toPhone, message) {
  const cleanPhone = normalizePhone(toPhone);
  if (!cleanPhone || !message) {
    return { ok: false, provider: 'none', error: 'Відсутній номер телефону або текст SMS' };
  }

  if (process.env.SMS_DRY_RUN === 'true') {
    console.log(`[SMS TEST -> ${cleanPhone}]: ${message}`);
    return { ok: true, provider: 'console_test', phone: cleanPhone, message };
  }

  const apiUrl = process.env.SMS_API_URL || 'https://sms-fly.ua/api/v2/api.php';
  const apiKey = process.env.SMS_API_KEY;
  const senderName = process.env.SMS_SENDER || 'InfoCenter';

  if (apiUrl && apiKey) {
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

      console.log('[SMS-FLY OK]:', data);
      return { ok: true, provider: 'sms-fly', data };
    } catch (err) {
      console.error('[SMS-FLY NETWORK ERROR]:', err.message);
      return { ok: false, provider: 'sms-fly', error: err.message };
    }
  }

  console.log(`[SMS -> ${cleanPhone}]: ${message}`);
  return { ok: true, provider: 'console_fallback' };
}

module.exports = {
  normalizePhone,
  sendSms,
};