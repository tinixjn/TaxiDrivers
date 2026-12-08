export const DEFAULT_DRIVER_PHOTO = './assets/icons/driver-default.png';

export function showAlert(title, message, options = {}) {
  document.getElementById('alert-title').textContent = title;
  document.getElementById('alert-message').textContent = message;

  const sendLinkBtn =
    document.getElementById('alert-send-link-btn') ||
    document.querySelector('#alert-modal [data-send-link], #alert-modal .send-link-btn');

  if (sendLinkBtn) {
    if (options && options.showSendLink === true) {
      sendLinkBtn.classList.remove('hidden');
      sendLinkBtn.dataset.driverId = options.driverId ? String(options.driverId) : '';
    } else {
      sendLinkBtn.classList.add('hidden');
      delete sendLinkBtn.dataset.driverId;
    }
  }

  document.getElementById('alert-modal').classList.remove('hidden');
}

export function closeAllModals() {
  document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
}

export function switchTab(tabId) {
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-content').forEach((t) => {
    t.classList.toggle('active', t.id === tabId);
  });
}

export function normalizeShiftStatus(driver) {
  if (driver?.isOffToday || driver?.status === 'off_today' || driver?.status === 'offline') {
    return 'off_today';
  }
  if (driver?.status === 'busy' || driver?.status === 'on_order' || driver?.shiftStatus === 'busy') {
    return 'busy';
  }
  return 'available';
}

export function isDriverOnShift(driver) {
  const shiftStatus = normalizeShiftStatus(driver);
  const hasActiveGeo =
    Boolean(driver?.geolocationActive) ||
    Boolean(driver?.liveLocation) ||
    Boolean(driver?.hasGeo);

  if (shiftStatus === 'off_today' && !hasActiveGeo) {
    return false;
  }

  return hasActiveGeo || shiftStatus === 'available' || shiftStatus === 'busy';
}

export function getShiftStatusLabel(shiftStatus) {
  switch (shiftStatus) {
    case 'busy':
      return 'Виконує';
    case 'off_today':
      return 'Сьогодні не працює';
    case 'available':
    default:
      return 'Вільний';
  }
}

export function getCarClassLabel(carClass) {
  switch ((carClass || '').toLowerCase()) {
    case 'economy':
      return 'Економ';
    case 'standard':
      return 'Стандарт';
    case 'comfort':
      return 'Комфорт';
    case 'business':
      return 'Бізнес';
    default:
      return carClass || 'Економ';
  }
}

export function normalizeDriverTags(tags) {
  if (Array.isArray(tags)) {
    return [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))];
  }
  if (typeof tags === 'string') {
    return [...new Set(tags.split(',').map((t) => t.trim()).filter(Boolean))];
  }
  return [];
}

export function syncTopActionButtonForTab(tabName) {
  const topBtn = document.getElementById('open-new-order-btn');
  if (!topBtn) return;

  topBtn.classList.remove('hidden');

  if (tabName === 'drivers-tab') {
    topBtn.textContent = '+ ДОДАТИ ВОДІЯ';
    topBtn.dataset.mode = 'add-driver';
  } else if (tabName === 'reports-tab') {
    topBtn.textContent = '+ ЗГЕНЕРУВАТИ';
    topBtn.dataset.mode = 'generate-report';
  } else {
    topBtn.textContent = '+ НОВЕ ЗАМОВЛЕННЯ';
    topBtn.dataset.mode = 'new-order';
  }
}

export function renderBottomActiveOrders(orders, focusedOrderId = null) {
  const bar = document.getElementById('active-orders-bar');
  const active = orders.filter((o) => o.status === 'active');

  if (active.length === 0) {
    bar.innerHTML = `
      <div class="mini-order-card">
        <div>Активні замовлення відсутні</div>
        <div class="order-sub">Натисніть «+ НОВЕ ЗАМОВЛЕННЯ», щоб створити поїздку</div>
      </div>
    `;
    return;
  }

  bar.innerHTML = active
    .map((o) => {
      const isFocused = focusedOrderId !== null && Number(o.id) === Number(focusedOrderId);
      const stageBadge =
        o.tripStageLabel ||
        (o.tripStage === 'passenger_on_board' ? 'Пасажир у авто' : 'Водій їде на точку');
      return `
      <div
        class="mini-order-card track-order-card ${isFocused ? 'focused-order' : ''}"
        data-order-id="${o.id}"
        title="Натисніть, щоб відстежити водія та маршрут"
      >
        <div class="mini-order-header">
          <div>Замовлення #${o.id} • <span>${stageBadge}</span></div>
          ${
            isFocused
              ? `<button type="button" class="close-focused-order-btn" title="Повернутись до всіх водіїв">✕</button>`
              : ''
          }
        </div>
        <div class="order-sub">${o.pickupAddress} – Виконується</div>
      </div>
    `;
    })
    .join('');
}

export function renderOrdersList(orders, filterStatus) {
  const container = document.getElementById('orders-list');
  const filtered =
    filterStatus === 'all' ? orders : orders.filter((o) => o.status === filterStatus);

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="order-capsule-row" style="grid-template-columns: 1fr;">
        <span>Замовлень за обраним фільтром немає</span>
      </div>
    `;
    return;
  }

  const statusMap = {
    pending: 'ОЧІКУВАННЯ',
    active: 'ВИКОНУЮТЬСЯ',
    completed: 'ЗАВЕРШЕНІ',
    cancelled: 'СКАСОВАНІ',
  };

  container.innerHTML = filtered
    .map((o) => {
      const createdDate = o.createdAt ? new Date(o.createdAt) : new Date();
      const timeStr = createdDate.toLocaleTimeString('uk-UA', {
        hour: '2-digit',
        minute: '2-digit',
      });
      const priceInt = Math.round(parseFloat(o.price));
      const statusLabel = statusMap[o.status] || o.status.toUpperCase();

      return `
        <div class="order-capsule-row">
          <span>${o.id}</span>
          <span>${timeStr}</span>
          <span class="order-col-route" title="${o.pickupAddress} → ${o.dropoffAddress}">${o.pickupAddress} → ${o.dropoffAddress}</span>
          <span>${priceInt} ГРН</span>
          <span class="order-col-status">${statusLabel}</span>
          <button type="button" class="btn-order-details order-details-btn" data-id="${o.id}">ДЕТАЛЬНІШЕ</button>
        </div>
      `;
    })
    .join('');
}

export function renderDriversGrid(drivers = []) {
  const grid = document.getElementById('drivers-grid');
  if (!grid) return;

  if (!Array.isArray(drivers) || drivers.length === 0) {
    grid.innerHTML = `<div class="empty-state">Водіїв за обраними критеріями не знайдено.</div>`;
    return;
  }

  grid.innerHTML = drivers
    .map((d) => {
      const shiftStatus = normalizeShiftStatus(d);
      const shiftLabel = getShiftStatusLabel(shiftStatus);
      const classLabel = getCarClassLabel(d.carClass || d.tariff);
      const tags = normalizeDriverTags(d.tags);
      const photoSrc = d.photoUrl || d.photo || DEFAULT_DRIVER_PHOTO;

      const tagsHtml = tags.length
        ? `<div class="driver-tags-list">${tags
            .map((tag) => `<span class="driver-tag-chip">${tag}</span>`)
            .join('')}</div>`
        : `<div class="driver-tags-list"><span class="driver-tag-chip muted">Без тегів</span></div>`;

      return `
        <div class="driver-card" data-driver-id="${d.id}">
          <div class="driver-card-top">
            <img
              src="${photoSrc}"
              alt="${d.fullName}"
              class="driver-avatar"
              onerror="if (this.dataset.fb !== '1') { this.dataset.fb = '1'; this.src = '${DEFAULT_DRIVER_PHOTO}'; }"
            />
            <div class="driver-card-info">
              <div class="driver-name">${d.fullName}</div>
              <div class="driver-car"><em>${d.carModel} ${d.carNumber}</em></div>
              <div class="driver-meta">Статус: <strong>${shiftLabel}</strong></div>
              <div class="driver-meta">Клас: <strong>${classLabel}</strong> • Рейтинг: <strong>${d.rating ?? '5.0'}</strong></div>
            </div>
          </div>
          ${tagsHtml}
          <div class="driver-card-actions">
            <button type="button" class="btn-secondary edit-driver-btn" data-id="${d.id}">РЕДАГУВАТИ</button>
            <button type="button" class="btn-secondary connect-driver-gps-btn" data-id="${d.id}">ГЕОЛОКАЦІЯ</button>
            <button type="button" class="btn-secondary send-link-driver-btn" data-id="${d.id}">НАДІСЛАТИ ПОСИЛАННЯ</button>
            <button type="button" class="delete-driver-btn" data-id="${d.id}">ВИДАЛИТИ</button>
          </div>
        </div>
      `;
    })
    .join('');
}

export function renderDispatcherProfileCard(user = {}) {
  const nameEl = document.getElementById('profile-full-name');
  const roleEl = document.getElementById('profile-role');
  const cityEl = document.getElementById('profile-city');
  const emailEl = document.getElementById('profile-email');

  const fullName =
    user?.fullName ||
    [user?.surname, user?.name].filter(Boolean).join(' ') ||
    'Диспетчер зміни';

  const rawRole = String(user?.role || 'dispatcher').toLowerCase();
  const roleLabel =
    rawRole === 'admin'
      ? 'Адміністратор'
      : rawRole === 'dispatcher'
      ? 'Диспетчер'
      : user?.role || 'Диспетчер';

  const cityLabel = user?.city || user?.location || 'Київ';
  const contactLabel = user?.email || user?.login || '—';

  if (nameEl) nameEl.textContent = fullName;
  if (roleEl) roleEl.textContent = roleLabel;
  if (cityEl) cityEl.textContent = cityLabel;
  if (emailEl) emailEl.textContent = contactLabel;
}