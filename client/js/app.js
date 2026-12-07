import { API_URL, apiRequest } from './api.js';
import {
  initDriverDispatch,
  openDriverMatchModal,
  setActiveChatOrder,
  stopDriverTracking,
  setFocusedTrackingOrder,
  getFocusedTrackingOrder,
  getOrderTrackingSnapshot,
  setDriverReplyHandler,
  pushOrderChatMessage,
  completeOrderAutomaticallyByGps,
} from './driver-dispatch.js';
import {
  showAlert,
  closeAllModals,
  switchTab,
  renderBottomActiveOrders,
  renderOrdersList,
  renderDriversGrid,
  renderDispatcherProfileCard,
  syncTopActionButtonForTab,
  normalizeShiftStatus,
  isDriverOnShift,
  normalizeDriverTags,
  DEFAULT_DRIVER_PHOTO,
} from './ui.js';
import {
  initOrderPricing,
  updateOrderPricePreview,
  resetOrderRouteState,
  getSelectedRouteCoords,
  applyDraggedRoutePoint,
} from './order-pricing.js';
import {
  hasHouseOrSpecificPoint,
  clearOrderRouteFromMap,
  showOrderAndDriverOnMap,
  updateLiveDriverMarker,
  searchLocalAddresses,
  setRoutePointDragHandler,
} from './map-order-interactive.js';
import {
  isDemoDriverId,
  resolveDispatcherCityCenter,
  archiveStalePendingOrders,
  startDemoDriversLiveLoop,
  runDemoDriverOrderTracking,
} from './demo-mode.js';

const LOCAL_DRIVERS_STORAGE_KEY = 'taxi_local_drivers_v1';
const DELETED_DRIVERS_STORAGE_KEY = 'taxi_deleted_drivers_v1';
const REPORTS_ARCHIVE_STORAGE_KEY = 'taxi_reports_archive_v1';
const CANCELLED_ORDERS_STORAGE_KEY = 'taxi_cancelled_orders_v1';
const LIVE_GPS_MAX_AGE_MS = 3 * 60 * 1000;

function loadCancelledOrderIds() {
  try {
    const raw = localStorage.getItem(CANCELLED_ORDERS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(Number).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function saveCancelledOrderId(orderId) {
  try {
    const set = new Set([...loadCancelledOrderIds(), Number(orderId)]);
    localStorage.setItem(CANCELLED_ORDERS_STORAGE_KEY, JSON.stringify([...set]));
  } catch {
    // Ігноруємо помилку сховища
  }
}

function clearCancelledOrderId(orderId) {
  try {
    const next = loadCancelledOrderIds().filter((id) => Number(id) !== Number(orderId));
    localStorage.setItem(CANCELLED_ORDERS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ігноруємо помилку сховища
  }
}

function hasFreshRealGpsSignal(driver) {
  if (!driver || isDemoDriverId(driver.id)) return false;

  const lat = Number(driver.lat);
  const lng = Number(driver.lng);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0;
  if (!hasCoords) return false;

  const hasSignalFlag =
    driver.locationSource === 'real' ||
    driver.gpsActive === true ||
    driver.isTracking === true ||
    Boolean(driver.lastLocationAt) ||
    Boolean(driver.updatedAt);

  if (!hasSignalFlag) return false;

  const rawTime = driver.lastLocationAt || driver.updatedAt;
  if (!rawTime) return true;

  const parsedMs = new Date(rawTime).getTime();
  if (!Number.isFinite(parsedMs)) return true;

  return Date.now() - parsedMs <= LIVE_GPS_MAX_AGE_MS;
}

function calcDistanceMeters(lat1, lng1, lat2, lng2) {
  const aLat = Number(lat1);
  const aLng = Number(lng1);
  const bLat = Number(lat2);
  const bLng = Number(lng2);
  if (
    !Number.isFinite(aLat) ||
    !Number.isFinite(aLng) ||
    !Number.isFinite(bLat) ||
    !Number.isFinite(bLng)
  ) {
    return Infinity;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function syncDriverShiftByRule(driver) {
  if (isDemoDriverId(driver.id)) {
    const explicitlyOffShift =
      driver.shiftStatus === 'off_today' ||
      driver.status === 'offline' ||
      driver.onShift === false;

    if (explicitlyOffShift) {
      return {
        ...driver,
        onShift: false,
        shiftStatus: 'off_today',
        status: 'offline',
      };
    }

    const isBusy =
      driver.status === 'busy' ||
      driver.status === 'on_order' ||
      driver.shiftStatus === 'busy';

    return {
      ...driver,
      onShift: true,
      shiftStatus: isBusy ? 'busy' : 'available',
      status: isBusy ? 'busy' : 'available',
    };
  }

  // Для реальних водіїв (ID >= 3) статус «на зміні» визначається активним сигналом з OwnTracks
  const gpsActive = hasFreshRealGpsSignal(driver);
  if (!gpsActive) {
    return {
      ...driver,
      onShift: false,
      shiftStatus: 'off_today',
      status: 'offline',
    };
  }

  const isBusy =
    driver.status === 'busy' ||
    driver.status === 'on_order' ||
    driver.shiftStatus === 'busy';

  return {
    ...driver,
    onShift: true,
    shiftStatus: isBusy ? 'busy' : 'available',
    status: isBusy ? 'busy' : 'available',
  };
}

function getNextDriverId(driversList = allDrivers) {
  const numericIds = driversList
    .map((d) => Number(d.id))
    .filter((n) => Number.isInteger(n) && n >= 3 && n < 1_000_000_000);
  const maxExisting = numericIds.length ? Math.max(...numericIds) : 2;
  return Math.max(3, maxExisting + 1);
}

let allOrders = [];
let allDrivers = [];
let currentOrderFilter = 'all';
let map = null;
let driverMarkers = [];
let activeTrackedDriverId = null;
let pendingDeleteDriverId = null;
let hasCenteredOnDriversOnce = false;
let stopDemoLoop = null;

let currentDriverShiftFilter = 'all';
let currentDriverClassFilter = 'all';
let currentDriverTagFilter = 'all';
let currentDriverSort = 'default';
let currentSearchQuery = '';
let activeTabName = 'map-tab';
let activeChatRecipient = 'Водію';
let selectedOrderTags = [];

let selectedNewDriverPhoto = DEFAULT_DRIVER_PHOTO;
let selectedEditDriverPhoto = DEFAULT_DRIVER_PHOTO;
let newDriverTags = [];
let editDriverTags = [];

const authScreen = document.getElementById('auth-screen');
const mainScreen = document.getElementById('main-screen');
const loginForm = document.getElementById('login-form');
const registerForm = document.getElementById('register-form');
const profileDropdown = document.getElementById('profile-dropdown');
const searchInputEl = document.getElementById('address-search-input');
const mapSearchSuggestionsEl = document.getElementById('map-search-suggestions');
let mapSearchDebounceTimer = null;

setRoutePointDragHandler((pointType, moved) => {
  applyDraggedRoutePoint(pointType, moved, allOrders);
});

function loadStoredDrivers() {
  try {
    const raw = localStorage.getItem(LOCAL_DRIVERS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(enrichDriverRecord) : [];
  } catch {
    return [];
  }
}

function saveStoredDrivers(list) {
  try {
    localStorage.setItem(LOCAL_DRIVERS_STORAGE_KEY, JSON.stringify(list.map(enrichDriverRecord)));
  } catch {
    // Ігноруємо помилку квоти сховища
  }
}

function loadDeletedDriverIds() {
  try {
    const raw = localStorage.getItem(DELETED_DRIVERS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(Number).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function saveDeletedDriverIds(ids) {
  try {
    localStorage.setItem(DELETED_DRIVERS_STORAGE_KEY, JSON.stringify([...new Set(ids.map(Number))]));
  } catch {
    // Ігноруємо помилку сховища
  }
}

function mergeDriversWithLocalCache(serverDrivers = []) {
  const deletedSet = new Set(loadDeletedDriverIds());
  const cached = loadStoredDrivers().filter((d) => !deletedSet.has(Number(d.id)));
  const cachedById = new Map(cached.map((d) => [Number(d.id), d]));
  const mergedMap = new Map();

  for (const sDriver of serverDrivers) {
    const id = Number(sDriver.id);
    if (deletedSet.has(id)) continue;

    const localMatch = cachedById.get(id);
    const sLat = Number(sDriver.lat);
    const sLng = Number(sDriver.lng);
    const hasServerCoords =
      Number.isFinite(sLat) && Number.isFinite(sLng) && sLat !== 0 && sLng !== 0;

    const lLat = Number(localMatch?.lat);
    const lLng = Number(localMatch?.lng);
    const hasLocalCoords =
      isDemoDriverId(id) &&
      Number.isFinite(lLat) &&
      Number.isFinite(lLng) &&
      lLat !== 0 &&
      lLng !== 0;

    const combined = localMatch
      ? {
          ...localMatch,
          ...sDriver,
          lat:
            isDemoDriverId(id) && hasLocalCoords
              ? lLat
              : hasServerCoords
              ? sLat
              : hasLocalCoords
              ? lLat
              : undefined,
          lng:
            isDemoDriverId(id) && hasLocalCoords
              ? lLng
              : hasServerCoords
              ? sLng
              : hasLocalCoords
              ? lLng
              : undefined,
          locationSource: isDemoDriverId(id) ? 'demo' : sDriver.locationSource || 'real',
          tags: sDriver.tags?.length ? sDriver.tags : localMatch.tags,
          photoUrl: sDriver.photoUrl || localMatch.photoUrl,
          rating: sDriver.rating ?? localMatch.rating ?? '5.0',
        }
      : {
          ...sDriver,
          lat: hasServerCoords ? sLat : undefined,
          lng: hasServerCoords ? sLng : undefined,
        };

    mergedMap.set(id, enrichDriverRecord(combined));
  }

  for (const cDriver of cached) {
    const id = Number(cDriver.id);
    if (!mergedMap.has(id)) {
      mergedMap.set(id, enrichDriverRecord(cDriver));
    }
  }

  const result = Array.from(mergedMap.values());
  saveStoredDrivers(result);
  return result;
}

function appendOrderChatMessage(orderId, senderRole, text) {
  pushOrderChatMessage(orderId, senderRole, text);
}

document.querySelectorAll('.close-modal').forEach((btn) => {
  btn.addEventListener('click', closeAllModals);
});

profileDropdown?.addEventListener('click', (e) => {
  e.stopPropagation();
});

document.getElementById('profile-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  const savedUser = JSON.parse(localStorage.getItem('user') || 'null');
  renderDispatcherProfileCard(savedUser || {});
  profileDropdown.classList.toggle('hidden');
});

document.addEventListener('click', () => {
  profileDropdown.classList.add('hidden');
});

document.getElementById('show-register').addEventListener('click', (e) => {
  e.preventDefault();
  loginForm.classList.add('hidden');
  registerForm.classList.remove('hidden');
});

document.getElementById('show-login').addEventListener('click', (e) => {
  e.preventDefault();
  registerForm.classList.add('hidden');
  loginForm.classList.remove('hidden');
});

registerForm.addEventListener('submit', async (e) => {
  e.preventDefault();

  const surname = document.getElementById('reg-surname').value.trim();
  const name = document.getElementById('reg-name').value.trim();
  const password = document.getElementById('reg-password').value;
  const confirmPassword = document.getElementById('reg-confirm-password').value;

  if (password !== confirmPassword) {
    return showAlert('ПОМИЛКА', 'Введені паролі не збігаються. Перевірте правильність введення.');
  }

  try {
    await apiRequest('/auth/register', 'POST', {
      fullName: `${surname} ${name}`,
      role: document.getElementById('reg-role').value,
      email: document.getElementById('reg-email').value,
      password: password,
    });
    showAlert('УСПІШНО', 'Обліковий запис створено. Тепер увійдіть у систему.');
    registerForm.reset();
    registerForm.classList.add('hidden');
    loginForm.classList.remove('hidden');
  } catch (err) {
    showAlert('ПОМИЛКА РЕЄСТРАЦІЇ', err.message);
  }
});

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const data = await apiRequest('/auth/login', 'POST', {
      email: document.getElementById('login-email').value,
      password: document.getElementById('login-password').value,
    });
    localStorage.setItem('token', data.token);
    localStorage.setItem('user', JSON.stringify(data.user));
    initWorkspace(data.user);
  } catch (err) {
    showAlert('ПОМИЛКА ВХОДУ', err.message);
  }
});

document.getElementById('logout-btn').addEventListener('click', () => {
  localStorage.removeItem('token');
  localStorage.removeItem('user');
  profileDropdown.classList.add('hidden');
  mainScreen.classList.remove('active');
  authScreen.classList.add('active');
});

document.getElementById('toggle-sidebar-btn').addEventListener('click', () => {
  document.getElementById('sidebar').classList.toggle('collapsed');
  if (map) {
    setTimeout(() => map.invalidateSize(), 260);
  }
});

function initMap() {
  if (map || typeof L === 'undefined') return;
  const savedUser = JSON.parse(localStorage.getItem('user') || 'null');
  const initialCity = savedUser?.city || savedUser?.location || '';
  const defaultCoords = initialCity.toLowerCase().includes('кривий ріг')
    ? [47.9105, 33.3918]
    : [50.4501, 30.5234];

  map = L.map('map-container').setView(defaultCoords, 13);
  window.taxiMap = map;

  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap',
  }).addTo(map);
}

async function centerMapOnCity(cityName) {
  initMap();
  if (!map) return;
  const center = await resolveDispatcherCityCenter(cityName);
  map.setView(center, 13);
  hasCenteredOnDriversOnce = true;
}

function getCarIcon() {
  return L.icon({
    iconUrl: './assets/icons/car-marker.png',
    iconSize: [36, 24],
    iconAnchor: [18, 12],
    popupAnchor: [0, -12],
  });
}

let latestDriverCoordsById = new Map();

function syncLatestDriversCoords(drivers) {
  const nextMap = new Map();

  drivers.forEach((d) => {
    const id = Number(d.id);
    const enriched = enrichDriverRecord(d);

    if (!isDriverOnShift(enriched)) {
      return;
    }

    const lat = Number(enriched.lat);
    const lng = Number(enriched.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) {
      return;
    }

    if (isDemoDriverId(id)) {
      nextMap.set(id, {
        ...enriched,
        lat,
        lng,
        locationSource: 'demo',
      });
      return;
    }

    if (hasFreshRealGpsSignal(enriched)) {
      nextMap.set(id, {
        ...enriched,
        lat,
        lng,
        locationSource: 'real',
      });
    }
  });

  latestDriverCoordsById = nextMap;
}

function centerMapOnDriversIfNeeded() {
  if (!map || hasCenteredOnDriversOnce) return;
  if (getFocusedTrackingOrder() || activeTrackedDriverId) return;

  const targetDriver = Array.from(latestDriverCoordsById.values()).find(
    (d) => Number.isFinite(Number(d.lat)) && Number.isFinite(Number(d.lng))
  );

  if (targetDriver) {
    map.setView([Number(targetDriver.lat), Number(targetDriver.lng)], 14);
    hasCenteredOnDriversOnce = true;
  }
}

function updateMapMarkers(drivers) {
  initMap();
  if (!map) return;

  if (Array.isArray(drivers) && drivers.length) {
    syncLatestDriversCoords(drivers);
  }

  driverMarkers.forEach((m) => map.removeLayer(m));
  driverMarkers = [];

  const focusedOrderId = getFocusedTrackingOrder();
  const focusedOrder = focusedOrderId
    ? allOrders.find((o) => Number(o.id) === Number(focusedOrderId))
    : null;
  const focusedDriverId = focusedOrder
    ? Number(getOrderTrackingSnapshot(focusedOrder.id)?.driverId ?? focusedOrder.driverId)
    : Number(activeTrackedDriverId || 0);

  const carIcon = getCarIcon();
  const listToRender = Array.from(latestDriverCoordsById.values());

  listToRender.forEach((d) => {
    const driverId = Number(d.id);
    if (focusedOrderId && focusedDriverId && driverId === focusedDriverId) {
      return;
    }

    if (!isDriverOnShift(d)) {
      return;
    }

    const lat = Number(d.lat);
    const lng = Number(d.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    const statusLabel = d.status === 'available' ? 'Вільний' : 'На замовленні';
    const marker = L.marker([lat, lng], {
      icon: carIcon,
      pane: 'markerPane',
      zIndexOffset: 2000,
    })
      .addTo(map)
      .bindPopup(`<b>${d.fullName}</b><br>${d.carModel} (${d.carNumber})<br>Статус: ${statusLabel}`);
    driverMarkers.push(marker);
  });

  centerMapOnDriversIfNeeded();
  setTimeout(() => {
    if (map) map.invalidateSize();
  }, 150);
}

function enrichDriverRecord(rawDriver) {
  const shiftSynced = syncDriverShiftByRule(rawDriver);
  const shiftStatus = normalizeShiftStatus(shiftSynced);
  const tags = normalizeDriverTags(rawDriver.tags);
  const photoUrl = rawDriver.photoUrl || rawDriver.photo || DEFAULT_DRIVER_PHOTO;
  return {
    ...shiftSynced,
    shiftStatus,
    tags,
    photoUrl,
  };
}

function syncTagButtonsState(formType, selectedList = []) {
  const activeSet = new Set(normalizeDriverTags(selectedList));
  document.querySelectorAll(`.tag-preset-btn[data-form="${formType}"]`).forEach((btn) => {
    const tag = btn.dataset.tag;
    btn.classList.toggle('active', activeSet.has(tag));
  });
}

function getFilteredAndSortedDrivers() {
  const q = currentSearchQuery.trim().toLowerCase();

  const filtered = allDrivers.filter((d) => {
    const enriched = enrichDriverRecord(d);
    const shiftStatus = normalizeShiftStatus(enriched);
    const onShift = isDriverOnShift(enriched);

    if (currentDriverShiftFilter === 'on_shift' && !onShift) {
      return false;
    }
    if (currentDriverShiftFilter === 'available' && shiftStatus !== 'available') {
      return false;
    }
    if (currentDriverShiftFilter === 'busy' && shiftStatus !== 'busy') {
      return false;
    }
    if (currentDriverShiftFilter === 'off_today' && onShift) {
      return false;
    }

    const dClass = String(enriched.carClass || enriched.tariff || '').toLowerCase();
    if (currentDriverClassFilter !== 'all' && dClass !== currentDriverClassFilter) {
      return false;
    }

    const tags = normalizeDriverTags(enriched.tags);
    if (currentDriverTagFilter !== 'all' && !tags.includes(currentDriverTagFilter)) {
      return false;
    }

    if (q) {
      const haystack = [
        enriched.fullName,
        enriched.phone,
        enriched.carModel,
        enriched.carNumber,
        enriched.carClass,
        enriched.tariff,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  if (currentDriverSort === 'rating_desc') {
    return [...filtered].sort((a, b) => Number(b.rating ?? 5) - Number(a.rating ?? 5));
  }
  if (currentDriverSort === 'name_asc') {
    return [...filtered].sort((a, b) =>
      String(a.fullName || '').localeCompare(String(b.fullName || ''), 'uk')
    );
  }
  return filtered;
}

function applyDriversView() {
  renderDriversGrid(getFilteredAndSortedDrivers());
}

function syncSearchPlaceholderForTab(tabName) {
  if (!searchInputEl) return;
  if (tabName === 'drivers-tab') {
    searchInputEl.placeholder = 'ПОШУК ВОДІЯ, АВТО АБО НОМЕРА';
  } else if (tabName === 'reports-tab') {
    searchInputEl.placeholder = 'ПОШУК ЗВІТУ, ВОДІЯ, ДИСПЕТЧЕРА АБО ТИПУ';
  } else {
    searchInputEl.placeholder = 'ПОШУК АДРЕСИ';
  }
}

function readImageFileAsDataUrl(file, onLoaded) {
  const reader = new FileReader();
  reader.onload = () => {
    onLoaded(String(reader.result || ''), file.name);
  };
  reader.readAsDataURL(file);
}

async function returnToOverviewMap() {
  setFocusedTrackingOrder(null);
  activeTrackedDriverId = null;
  initMap();
  if (map) {
    clearOrderRouteFromMap(map);
    setTimeout(() => map.invalidateSize(), 100);
  }
  try {
    const drivers = await apiRequest('/drivers');
    allDrivers = mergeDriversWithLocalCache(drivers);
    syncLatestDriversCoords(allDrivers);
    applyDriversView();
    updateMapMarkers(allDrivers);
  } catch (err) {
    console.error('Помилка оновлення водіїв на карті:', err);
  }
}

document.getElementById('back-to-overview-map-btn')?.addEventListener('click', async () => {
  await returnToOverviewMap();
  renderBottomActiveOrders(allOrders, null);
});

function ensureDemoLoopStarted() {
  if (stopDemoLoop) return;

  stopDemoLoop = startDemoDriversLiveLoop({
    getDrivers: () => allDrivers,
    getCityCenter: async () => {
      const savedUser = JSON.parse(localStorage.getItem('user') || 'null');
      return resolveDispatcherCityCenter(savedUser?.city || savedUser?.location || '');
    },
    onTick: (updatedDemoDrivers) => {
      allDrivers = updatedDemoDrivers.map(enrichDriverRecord);
      syncLatestDriversCoords(allDrivers);
      applyDriversView();
      if (map && !getFocusedTrackingOrder()) {
        updateMapMarkers();
      }
    },
    intervalMs: 4000,
  });
}

function initWorkspace(user) {
  authScreen.classList.remove('active');
  mainScreen.classList.add('active');
  const deletedSet = new Set(loadDeletedDriverIds());
  allDrivers = loadStoredDrivers()
    .filter((d) => !deletedSet.has(Number(d.id)))
    .map(enrichDriverRecord);
  renderDispatcherProfileCard(user || {});
  if (user?.city || user?.location) {
    centerMapOnCity(user.city || user.location);
  }
  ensureDemoLoopStarted();
  syncTopActionButtonForTab(activeTabName);
  syncSearchPlaceholderForTab(activeTabName);
  refreshAllData();
}

async function refreshAllData() {
  try {
    allOrders = await apiRequest('/orders');
    const localCancelledSet = new Set(loadCancelledOrderIds());
    allOrders = allOrders.map((o) => {
      if (localCancelledSet.has(Number(o.id)) && o.status !== 'completed') {
        return { ...o, status: 'cancelled' };
      }
      const snap = getOrderTrackingSnapshot(o.id);
      const stage = snap?.stage || o.tripStage || 'en_route_to_pickup';
      const stageLabel =
        snap?.stageLabel ||
        o.tripStageLabel ||
        (stage === 'passenger_on_board' ? 'Пасажир у авто' : 'Водій їде на точку');
      return { ...o, tripStage: stage, tripStageLabel: stageLabel };
    });
    allOrders = archiveStalePendingOrders(allOrders, 1);

    if (getFocusedTrackingOrder() !== null) {
      const focusedStillActive = allOrders.some(
        (o) => Number(o.id) === Number(getFocusedTrackingOrder()) && o.status === 'active'
      );
      if (!focusedStillActive) {
        setFocusedTrackingOrder(null);
        activeTrackedDriverId = null;
        if (map) {
          clearOrderRouteFromMap(map);
        }
      }
    }

    renderBottomActiveOrders(allOrders, getFocusedTrackingOrder());
    renderOrdersList(allOrders, currentOrderFilter);

    const drivers = await apiRequest('/drivers');
    allDrivers = mergeDriversWithLocalCache(drivers);
    const busyDriverIdsWithActiveOrder = new Set(
      allOrders
        .filter((o) => o.status === 'active' && o.driverId)
        .map((o) => Number(o.driverId))
    );

    allDrivers = allDrivers.map((d) => {
      const base = enrichDriverRecord(d);
      if (!isDriverOnShift(base)) {
        return base;
      }
      const isMarkedBusy =
        base.status === 'busy' || base.status === 'on_order' || base.shiftStatus === 'busy';
      if (isMarkedBusy && !busyDriverIdsWithActiveOrder.has(Number(base.id))) {
        return enrichDriverRecord({
          ...base,
          status: 'available',
          shiftStatus: 'available',
          onShift: true,
        });
      }
      return base;
    });

    saveStoredDrivers(allDrivers);
    syncLatestDriversCoords(allDrivers);
    applyDriversView();
    updateMapMarkers();

    const activeOrders = allOrders.filter((o) => o.status === 'active');
    for (const actOrder of activeOrders) {
      const drv =
        allDrivers.find((d) => Number(d.id) === Number(actOrder.driverId)) || actOrder.Driver;
      if (!drv) continue;

      if (isDemoDriverId(drv.id)) {
        await runDemoDriverOrderTracking({
          order: actOrder,
          driver: drv,
          map,
          allOrders,
          latestDriverCoordsById,
          getFocusedTrackingOrder,
          setFocusedTrackingOrder,
          setActiveTrackedDriverId: (id) => {
            activeTrackedDriverId = id;
          },
          renderBottomActiveOrders,
          updateMapMarkers,
          refreshAllData,
          onDriverEvent: (ordId, sender, msg) => {
            pushOrderChatMessage(ordId, sender, msg);
          },
        });
      } else {
        stopDriverTracking(actOrder.id);
        const liveDrv = latestDriverCoordsById.get(Number(drv.id)) || drv;
        const dLat = Number(actOrder.dropoffLat);
        const dLng = Number(actOrder.dropoffLng);
        if (
          hasFreshRealGpsSignal(liveDrv) &&
          Number.isFinite(dLat) &&
          Number.isFinite(dLng) &&
          calcDistanceMeters(liveDrv.lat, liveDrv.lng, dLat, dLng) <= 80
        ) {
          await completeOrderAutomaticallyByGps(actOrder.id);
          continue;
        }
        if (Number(getFocusedTrackingOrder()) === Number(actOrder.id) && map && hasFreshRealGpsSignal(liveDrv)) {
          updateLiveDriverMarker(map, liveDrv, 'Реальна геолокація (GPS)');
        }
      }
    }
  } catch (err) {
    console.error('Помилка оновлення даних:', err);
  }
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const tabName = btn.dataset.tab;
    activeTabName = tabName;
    switchTab(tabName);
    syncTopActionButtonForTab(tabName);
    syncSearchPlaceholderForTab(tabName);

    if (tabName === 'map-tab') {
      await returnToOverviewMap();
      return;
    }
    await refreshAllData();
  });
});

document.querySelectorAll('.filter-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentOrderFilter = btn.dataset.status;
    renderOrdersList(allOrders, currentOrderFilter);
  });
});

document.querySelectorAll('.driver-status-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.driver-status-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentDriverShiftFilter = btn.dataset.shiftFilter || 'all';
    applyDriversView();
  });
});

document.getElementById('driver-class-filter')?.addEventListener('change', (e) => {
  currentDriverClassFilter = e.target.value;
  applyDriversView();
});

document.getElementById('driver-tag-filter')?.addEventListener('change', (e) => {
  currentDriverTagFilter = e.target.value;
  applyDriversView();
});

document.getElementById('driver-sort-select')?.addEventListener('change', (e) => {
  currentDriverSort = e.target.value;
  applyDriversView();
});

document.getElementById('active-orders-bar')?.addEventListener('click', async (e) => {
  const closeBtn = e.target.closest('.close-focused-order-btn');
  if (closeBtn) {
    e.stopPropagation();
    await returnToOverviewMap();
    renderBottomActiveOrders(allOrders, null);
    return;
  }

  const card = e.target.closest('.track-order-card, [data-order-id], [data-id]');
  if (!card) return;

  const orderId = Number(card.dataset.orderId || card.dataset.id);
  allOrders = await apiRequest('/orders');
  const localCancelledSet = new Set(loadCancelledOrderIds());
  allOrders = allOrders.map((o) =>
    localCancelledSet.has(Number(o.id)) && o.status !== 'completed'
      ? { ...o, status: 'cancelled' }
      : o
  );
  renderBottomActiveOrders(allOrders, getFocusedTrackingOrder());
  renderOrdersList(allOrders, currentOrderFilter);

  const order = allOrders.find((item) => Number(item.id) === orderId);
  if (!order || order.status !== 'active') {
    if (Number(getFocusedTrackingOrder()) === orderId) {
      setFocusedTrackingOrder(null);
      activeTrackedDriverId = null;
      if (map) {
        clearOrderRouteFromMap(map);
      }
    }
    return;
  }

  switchTab('map-tab');
  initMap();
  if (map) {
    setTimeout(() => map.invalidateSize(), 100);
  }

  const drivers = await apiRequest('/drivers');
  allDrivers = mergeDriversWithLocalCache(drivers);
  syncLatestDriversCoords(allDrivers);
  const assignedDriver =
    allDrivers.find((d) => Number(d.id) === Number(order.driverId)) || order.Driver || null;

  if (map && assignedDriver) {
    setFocusedTrackingOrder(order.id);
    activeTrackedDriverId = assignedDriver.id;
    renderBottomActiveOrders(allOrders, getFocusedTrackingOrder());
    updateMapMarkers(allDrivers);
    await showOrderAndDriverOnMap(map, order, assignedDriver);

    if (isDemoDriverId(assignedDriver.id)) {
      await runDemoDriverOrderTracking({
        order,
        driver: assignedDriver,
        map,
        allOrders,
        latestDriverCoordsById,
        getFocusedTrackingOrder,
        setFocusedTrackingOrder,
        setActiveTrackedDriverId: (id) => {
          activeTrackedDriverId = id;
        },
        renderBottomActiveOrders,
        updateMapMarkers,
        refreshAllData,
        onDriverEvent: (ordId, sender, msg) => {
          pushOrderChatMessage(ordId, sender, msg);
        },
      });
    } else {
      stopDriverTracking(order.id);
      const liveDrv = latestDriverCoordsById.get(Number(assignedDriver.id)) || assignedDriver;
      if (hasFreshRealGpsSignal(liveDrv)) {
        updateLiveDriverMarker(map, liveDrv, 'Реальна геолокація (GPS)');
      }
    }
  }
});

document.body.addEventListener('click', async (e) => {
  const targetBtn = e.target.closest('.complete-order-btn');
  if (targetBtn) {
    const orderId = Number(targetBtn.dataset.id);
    try {
      await apiRequest(`/orders/${orderId}/complete`, 'PATCH');
      clearCancelledOrderId(orderId);
      stopDriverTracking(orderId);
      if (Number(getFocusedTrackingOrder()) === orderId) {
        setFocusedTrackingOrder(null);
        activeTrackedDriverId = null;
        if (map) {
          clearOrderRouteFromMap(map);
        }
      }
      document.getElementById('order-details-modal')?.classList.add('hidden');
      closeAllModals();
      showAlert('ПОЇЗДКУ ЗАВЕРШЕНО', `Замовлення #${orderId} закрито, водій знову вільний.`);
      refreshAllData();
    } catch (err) {
      showAlert('ПОМИЛКА', err.message);
    }
  }
});

document.body.addEventListener('click', async (e) => {
  const cancelBtn = e.target.closest('.cancel-order-btn');
  if (!cancelBtn) return;

  const orderId = Number(cancelBtn.dataset.id);
  stopDriverTracking(orderId);
  saveCancelledOrderId(orderId);

  try {
    await apiRequest(`/orders/${orderId}/cancel`, 'PATCH');
  } catch {
    try {
      await apiRequest(`/orders/${orderId}`, 'PATCH', { status: 'cancelled' });
    } catch {
      // Статус залишається скасованим у локальному стані
    }
  }

  allOrders = allOrders.map((o) =>
    Number(o.id) === orderId ? { ...o, status: 'cancelled' } : o
  );

  if (Number(getFocusedTrackingOrder()) === orderId) {
    setFocusedTrackingOrder(null);
    activeTrackedDriverId = null;
    if (map) {
      clearOrderRouteFromMap(map);
    }
  }

  renderBottomActiveOrders(allOrders, getFocusedTrackingOrder());
  renderOrdersList(allOrders, currentOrderFilter);
  document.getElementById('order-details-modal')?.classList.add('hidden');
  closeAllModals();
  showAlert('ЗАМОВЛЕННЯ СКАСОВАНО', `Заявку #${orderId} переведено у статус «СКАСОВАНІ».`);
});

function syncQuickMessageButtonsForRecipient(recipient) {
  const isClient = recipient === 'Клієнту';
  document.querySelectorAll('.quick-msg-btn').forEach((btn) => {
    const tpl = btn.dataset.template;
    const clientOnly =
      tpl === 'driver_info' ||
      tpl === 'arrived' ||
      tpl === 'completed' ||
      tpl === 'cancelled';
    const driverOnly =
      tpl === 'order_info' ||
      tpl === 'driver_reply_plus' ||
      tpl === 'driver_reply_minus';
    btn.classList.toggle('hidden', isClient ? !clientOnly : !driverOnly);
  });
}

async function handleDriverSmsOrTgReply(orderId, stageType, replyChar) {
  const id = Number(orderId);
  const order = allOrders.find((o) => Number(o.id) === id);
  if (!order) return;

  const cleanReply = String(replyChar || '').trim();

  if (stageType === 'accept') {
    if (cleanReply === '+') {
      clearCancelledOrderId(id);
      order.status = 'active';
      order.tripStage = 'en_route_to_pickup';
      order.tripStageLabel = 'Водій їде на точку';
      pushOrderChatMessage(id, 'Водій (+)', 'Замовлення прийнято, виїжджаю на точку.');
      if (order.driverId) {
        allDrivers = allDrivers.map((d) =>
          Number(d.id) === Number(order.driverId)
            ? enrichDriverRecord({ ...d, status: 'busy', shiftStatus: 'busy', onShift: true })
            : enrichDriverRecord(d)
        );
        saveStoredDrivers(allDrivers);
        syncLatestDriversCoords(allDrivers);
        updateMapMarkers(allDrivers);
        applyDriversView();
      }
      renderOrdersList(allOrders, currentOrderFilter);
      renderBottomActiveOrders(allOrders, getFocusedTrackingOrder());
      return;
    }

    if (cleanReply === '-') {
      const rejectedDriverId = Number(order.driverId);
      pushOrderChatMessage(id, 'Водій (-)', 'Відмовився від замовлення.');
      stopDriverTracking(id);
      if (rejectedDriverId) {
        allDrivers = allDrivers.map((d) =>
          Number(d.id) === rejectedDriverId
            ? enrichDriverRecord({ ...d, status: 'available', shiftStatus: 'available', onShift: true })
            : enrichDriverRecord(d)
        );
        saveStoredDrivers(allDrivers);
      }
      order.status = 'pending';
      order.driverId = null;
      renderOrdersList(allOrders, currentOrderFilter);
      renderBottomActiveOrders(allOrders, getFocusedTrackingOrder());
      document.getElementById('order-details-modal')?.classList.add('hidden');
      closeAllModals();
      showAlert(
        'ВОДІЙ ВІДМОВИВСЯ (-)',
        `Водій надіслав "-". Підбираємо наступного водія для замовлення #${id}.`
      );
      await openDriverMatchModal(
        { order },
        allDrivers,
        rejectedDriverId ? [rejectedDriverId] : []
      );
      return;
    }
  }

  if (stageType === 'board') {
    if (cleanReply === '+') {
      order.status = 'active';
      order.tripStage = 'passenger_on_board';
      order.tripStageLabel = 'Пасажир у авто';
      pushOrderChatMessage(id, 'Водій (+)', 'Пасажир сів в автомобіль, рушаємо.');
      renderOrdersList(allOrders, currentOrderFilter);
      renderBottomActiveOrders(allOrders, getFocusedTrackingOrder());
      return;
    }

    if (cleanReply === '-') {
      const snap = getOrderTrackingSnapshot(id);
      const waitingElapsedMs = snap?.arrivedPickupAt ? Date.now() - snap.arrivedPickupAt : 0;
      const isOverThreeMinutes = waitingElapsedMs > 3 * 60 * 1000;

      if (isOverThreeMinutes) {
        pushOrderChatMessage(
          id,
          'Система',
          'Водій надіслав "-", але відмова через відсутність пасажира недоступна після 3 хвилин очікування.'
        );
        showAlert(
          'ЛІМІТ ОЧІКУВАННЯ ПЕРЕВИЩЕНО',
          'Водій перебуває на точці більше 3 хвилин, тому не може надіслати "-" для скасування через відсутність пасажира.'
        );
        return;
      }

      stopDriverTracking(id);
      saveCancelledOrderId(id);
      order.status = 'cancelled';
      if (order.driverId) {
        allDrivers = allDrivers.map((d) =>
          Number(d.id) === Number(order.driverId)
            ? enrichDriverRecord({ ...d, status: 'available', shiftStatus: 'available', onShift: true })
            : enrichDriverRecord(d)
        );
        saveStoredDrivers(allDrivers);
      }
      try {
        await apiRequest(`/orders/${id}`, 'PATCH', { status: 'cancelled' });
      } catch {
        // Локально скасовано
      }
      pushOrderChatMessage(id, 'Водій (-)', 'Пасажира немає на точці (до 3 хв).');
      pushOrderChatMessage(
        id,
        'Клієнту (авто)',
        'Поїздку скасовано, оскільки пасажир не вийшов до автомобіля у відведений час.'
      );
      renderOrdersList(allOrders, currentOrderFilter);
      renderBottomActiveOrders(allOrders, getFocusedTrackingOrder());
      document.getElementById('order-details-modal')?.classList.add('hidden');
      closeAllModals();
      showAlert(
        'ПОЇЗДКУ СКАСОВАНО',
        `Водій надіслав "-". Замовлення #${id} скасовано, клієнту автоматично надіслано сповіщення.`
      );
    }
  }
}

setDriverReplyHandler(async (orderId, stageType, replyChar) => {
  await handleDriverSmsOrTgReply(orderId, stageType, replyChar);
});

document.body.addEventListener('click', (e) => {
  const targetBtn = e.target.closest('.chat-target-btn');
  if (targetBtn) {
    document.querySelectorAll('.chat-target-btn').forEach((b) => b.classList.remove('active'));
    targetBtn.classList.add('active');
    activeChatRecipient = targetBtn.dataset.target || 'Водію';
    syncQuickMessageButtonsForRecipient(activeChatRecipient);
    return;
  }

  const tplBtn = e.target.closest('.quick-msg-btn');
  if (!tplBtn) return;

  const titleText = document.getElementById('details-order-title')?.textContent || '';
  const orderId = Number(titleText.replace(/\D/g, ''));
  const order = allOrders.find((o) => Number(o.id) === orderId);
  if (!order) return;

  const driver =
    allDrivers.find((d) => Number(d.id) === Number(order.driverId)) || order.Driver || {};
  const input = document.getElementById('order-chat-input');
  if (!input) return;

  const templates = {
    order_info: `[Водію] Замовлення #${order.id}: ${order.pickupAddress} → ${order.dropoffAddress}, тариф ${order.tariff.toUpperCase()}, ${order.price} грн. Відповідь: "+" або "-".`,
    driver_reply_plus: `[Водію] Запит підтвердження (+): чи прийнято / чи пасажир сів в авто?`,
    driver_reply_minus: `[Водію] Запит відмови (-): відмова від замовлення або пасажира немає (до 3 хв на точці).`,
    driver_info: `[Клієнту] До вас їде ${driver.fullName || 'водій'} на ${driver.carModel || 'авто'} (${driver.carNumber || 'номер уточнюється'}).`,
    arrived: `[Клієнту] Водій прибув за адресою ${order.pickupAddress} та очікує на вас.`,
    completed: `[Клієнту] Поїздку за замовленням #${order.id} завершено. Вартість: ${order.price} грн. Дякуємо!`,
    cancelled: `[Клієнту] Поїздку за замовленням #${order.id} скасовано. Перепрошуємо за незручності.`,
  };

  input.value = templates[tplBtn.dataset.template] || '';
  input.focus();
});

document.getElementById('send-order-chat-btn')?.addEventListener('click', () => {
  const input = document.getElementById('order-chat-input');
  if (!input) return;
  const raw = input.value.trim();
  if (!raw) return;

  if (!raw.startsWith('[')) {
    input.value = `[${activeChatRecipient}] ${raw}`;
  }
}, true);

document.body.addEventListener('click', (e) => {
  if (e.target.closest('#active-orders-bar')) return;

  if (e.target.closest('#order-details-modal .close-modal')) {
    document.getElementById('order-details-modal')?.classList.add('hidden');
    return;
  }

  const detailsBtn = e.target.closest('.order-details-btn, .order-card[data-id], [data-order-id]');
  if (!detailsBtn) return;

  const orderId = Number(detailsBtn.dataset.id || detailsBtn.dataset.orderId);
  const order = allOrders.find((item) => Number(item.id) === orderId);
  if (!order) return;

  const driverText = order.Driver
    ? `${order.Driver.fullName} (${order.Driver.carModel}, ${order.Driver.carNumber})`
    : 'Не призначено';

  document.getElementById('details-order-title').textContent = `ЗАМОВЛЕННЯ #${order.id}`;
  document.getElementById('order-details-body').innerHTML = `
    <div><strong>Маршрут:</strong> ${order.pickupAddress} → ${order.dropoffAddress}</div>
    <div><strong>Тариф:</strong> ${order.tariff.toUpperCase()} | <strong>Відстань:</strong> ${order.distanceKm} км</div>
    <div><strong>Вартість:</strong> ${order.price} грн</div>
    <div><strong>Водій:</strong> ${driverText}</div>
  `;

  const actionsBox = document.getElementById('order-details-actions');
  if (order.status === 'active') {
    actionsBox.innerHTML = `
      <button type="button" class="btn-primary complete-order-btn" data-id="${order.id}">ЗАВЕРШИТИ ПОЇЗДКУ</button>
      <button type="button" class="btn-secondary cancel-order-btn" data-id="${order.id}">СКАСУВАТИ ЗАМОВЛЕННЯ</button>
      <button type="button" class="btn-cancel close-modal">ЗАКРИТИ</button>
    `;
  } else if (order.status === 'pending') {
    actionsBox.innerHTML = `
      <button type="button" class="btn-primary rematch-driver-btn" data-id="${order.id}">ОБРАТИ ВОДІЯ</button>
      <button type="button" class="btn-secondary cancel-order-btn" data-id="${order.id}">СКАСУВАТИ ЗАМОВЛЕННЯ</button>
      <button type="button" class="btn-cancel close-modal">ЗАКРИТИ</button>
    `;
  } else {
    actionsBox.innerHTML = `<button type="button" class="btn-primary close-modal">ЗАКРИТИ</button>`;
  }

  syncQuickMessageButtonsForRecipient(activeChatRecipient);
  document.getElementById('order-details-modal').classList.remove('hidden');
  setActiveChatOrder(order.id);
});

document.body.addEventListener('click', async (e) => {
  const rematchBtn = e.target.closest('.rematch-driver-btn');
  if (!rematchBtn) return;

  const orderId = Number(rematchBtn.dataset.id);
  const order = allOrders.find((item) => Number(item.id) === orderId);
  if (!order) return;

  document.getElementById('order-details-modal')?.classList.add('hidden');
  closeAllModals();
  await openDriverMatchModal({ order }, allDrivers);
});

document.body.addEventListener('click', (e) => {
  const orderTagBtn = e.target.closest('.order-tag-btn');
  if (orderTagBtn) {
    const tag = orderTagBtn.dataset.tag;
    if (!tag) return;
    selectedOrderTags = selectedOrderTags.includes(tag)
      ? selectedOrderTags.filter((t) => t !== tag)
      : [...selectedOrderTags, tag];
    orderTagBtn.classList.toggle('active', selectedOrderTags.includes(tag));
    return;
  }

  const presetBtn = e.target.closest('.tag-preset-btn');
  if (presetBtn) {
    const tagToToggle = presetBtn.dataset.tag;
    const formType = presetBtn.dataset.form || 'edit';
    if (!tagToToggle) return;

    if (formType === 'add') {
      newDriverTags = newDriverTags.includes(tagToToggle)
        ? newDriverTags.filter((t) => t !== tagToToggle)
        : [...newDriverTags, tagToToggle];
      syncTagButtonsState('add', newDriverTags);
    } else {
      editDriverTags = editDriverTags.includes(tagToToggle)
        ? editDriverTags.filter((t) => t !== tagToToggle)
        : [...editDriverTags, tagToToggle];
      syncTagButtonsState('edit', editDriverTags);
    }
    return;
  }

  const deleteBtn = e.target.closest('.delete-driver-btn');
  if (deleteBtn) {
    const driverId = Number(deleteBtn.dataset.id);
    const driver = allDrivers.find((d) => Number(d.id) === driverId);
    if (!driver) return;

    pendingDeleteDriverId = driverId;
    const msgEl = document.getElementById('delete-driver-message');
    if (msgEl) {
      msgEl.textContent = `Ви дійсно хочете видалити водія ${driver.fullName} (${driver.carModel}, ${driver.carNumber})?`;
    }
    document.getElementById('delete-driver-modal')?.classList.remove('hidden');
    return;
  }

  const editBtn = e.target.closest('.edit-driver-btn');
  if (!editBtn) return;

  const driverId = Number(editBtn.dataset.id);
  const driver = allDrivers.find((d) => Number(d.id) === driverId);
  if (!driver) return;

  const enriched = enrichDriverRecord(driver);
  selectedEditDriverPhoto = enriched.photoUrl || DEFAULT_DRIVER_PHOTO;
  editDriverTags = [...enriched.tags];

  document.getElementById('edit-driver-id').value = enriched.id;
  document.getElementById('edit-driver-name').value = enriched.fullName || '';
  document.getElementById('edit-driver-phone').value = enriched.phone || '';
  document.getElementById('edit-driver-car').value = enriched.carModel || '';
  document.getElementById('edit-driver-plate').value = enriched.carNumber || '';
  document.getElementById('edit-driver-class').value =
    (enriched.carClass || enriched.tariff || 'standard').toLowerCase();
  document.getElementById('edit-driver-shift-status').value = enriched.shiftStatus;

  syncTagButtonsState('edit', editDriverTags);

  const fileInput = document.getElementById('edit-driver-photo-file');
  if (fileInput) fileInput.value = '';

  const previewImg = document.getElementById('edit-driver-photo-preview');
  if (previewImg) previewImg.src = selectedEditDriverPhoto;

  const fileNameEl = document.getElementById('edit-driver-photo-name');
  if (fileNameEl) {
    fileNameEl.textContent =
      selectedEditDriverPhoto === DEFAULT_DRIVER_PHOTO ? 'Системне фото' : 'Завантажене фото';
  }

  document.getElementById('edit-driver-modal')?.classList.remove('hidden');
});

document.getElementById('confirm-delete-driver-btn')?.addEventListener('click', async () => {
  if (!pendingDeleteDriverId) return;

  const driverId = Number(pendingDeleteDriverId);
  const deletedDriver = allDrivers.find((d) => Number(d.id) === driverId);

  try {
    await apiRequest(`/drivers/${driverId}`, 'DELETE');
  } catch {
    // Видаляємо локально
  }

  const nextDeletedIds = [...loadDeletedDriverIds(), driverId];
  saveDeletedDriverIds(nextDeletedIds);

  allDrivers = allDrivers.filter((d) => Number(d.id) !== driverId);
  saveStoredDrivers(allDrivers);
  latestDriverCoordsById.delete(driverId);

  if (Number(activeTrackedDriverId) === driverId) {
    activeTrackedDriverId = null;
  }

  updateMapMarkers(allDrivers);
  applyDriversView();
  pendingDeleteDriverId = null;
  closeAllModals();
  showAlert(
    'ВОДІЯ ВИДАЛЕНО',
    deletedDriver ? `Водія ${deletedDriver.fullName} видалено з переліку.` : 'Водія видалено.'
  );
});

document.getElementById('add-driver-photo-file')?.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) {
    selectedNewDriverPhoto = DEFAULT_DRIVER_PHOTO;
    const previewImg = document.getElementById('add-driver-photo-preview');
    const fileNameEl = document.getElementById('add-driver-photo-name');
    if (previewImg) previewImg.src = DEFAULT_DRIVER_PHOTO;
    if (fileNameEl) fileNameEl.textContent = 'Системне фото';
    return;
  }

  readImageFileAsDataUrl(file, (dataUrl, fileName) => {
    selectedNewDriverPhoto = dataUrl || DEFAULT_DRIVER_PHOTO;
    const previewImg = document.getElementById('add-driver-photo-preview');
    const fileNameEl = document.getElementById('add-driver-photo-name');
    if (previewImg) previewImg.src = selectedNewDriverPhoto;
    if (fileNameEl) fileNameEl.textContent = fileName;
  });
});

document.getElementById('edit-driver-photo-file')?.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;

  readImageFileAsDataUrl(file, (dataUrl, fileName) => {
    selectedEditDriverPhoto = dataUrl || DEFAULT_DRIVER_PHOTO;
    const previewImg = document.getElementById('edit-driver-photo-preview');
    const fileNameEl = document.getElementById('edit-driver-photo-name');
    if (previewImg) previewImg.src = selectedEditDriverPhoto;
    if (fileNameEl) fileNameEl.textContent = fileName;
  });
});

document.getElementById('edit-driver-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();

  const driverId = Number(document.getElementById('edit-driver-id').value);
  const fullName = document.getElementById('edit-driver-name').value.trim();
  const phone = document.getElementById('edit-driver-phone').value.trim();
  const carModel = document.getElementById('edit-driver-car').value.trim();
  const carNumber = document.getElementById('edit-driver-plate').value.trim();
  const carClass = document.getElementById('edit-driver-class').value;
  const shiftStatus = document.getElementById('edit-driver-shift-status').value;
  const tags = normalizeDriverTags(editDriverTags);
  const photoUrl = selectedEditDriverPhoto || DEFAULT_DRIVER_PHOTO;

  const backendStatus =
    shiftStatus === 'busy'
      ? 'busy'
      : shiftStatus === 'off_today'
      ? 'offline'
      : 'available';

  const payload = {
    fullName,
    phone,
    carModel,
    carNumber,
    carClass,
    tariff: carClass,
    status: backendStatus,
    shiftStatus,
    onShift: shiftStatus === 'on_shift' || shiftStatus === 'available' || shiftStatus === 'busy',
    tags,
    photoUrl,
  };

  try {
    await apiRequest(`/drivers/${driverId}`, 'PATCH', payload);
  } catch {
    // Зберігаємо оновлення у локальному кеші
  }

  allDrivers = allDrivers.map((d) =>
    Number(d.id) === driverId ? enrichDriverRecord({ ...d, ...payload }) : enrichDriverRecord(d)
  );
  saveStoredDrivers(allDrivers);
  syncLatestDriversCoords(allDrivers);
  updateMapMarkers(allDrivers);
  applyDriversView();
  closeAllModals();
  showAlert('АНКЕТУ ОНОВЛЕНО', `Дані водія ${fullName} збережено.`);
});

function hideMapSearchSuggestions() {
  if (!mapSearchSuggestionsEl) return;
  mapSearchSuggestionsEl.innerHTML = '';
  mapSearchSuggestionsEl.classList.add('hidden');
}

function renderMapSearchSuggestions(items = []) {
  if (!mapSearchSuggestionsEl) return;
  if (!Array.isArray(items) || !items.length) {
    hideMapSearchSuggestions();
    return;
  }

  mapSearchSuggestionsEl.innerHTML = items
    .map(
      (item, idx) =>
        `<div class="suggestion-item" data-idx="${idx}" data-lat="${item.lat}" data-lon="${item.lon}" data-label="${item.label.replace(/"/g, '&quot;')}">${item.label}</div>`
    )
    .join('');
  mapSearchSuggestionsEl.classList.remove('hidden');
}

searchInputEl?.addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter' || activeTabName !== 'map-tab') return;
  e.preventDefault();

  const query = searchInputEl.value.trim();
  if (!query) return;

  hideMapSearchSuggestions();
  initMap();
  if (!map) return;

  try {
    const results = await searchLocalAddresses(query);
    if (results.length > 0) {
      map.setView([results[0].lat, results[0].lon], 16);
    }
  } catch {
    // Тихий режим
  }
});

mapSearchSuggestionsEl?.addEventListener('click', (e) => {
  const item = e.target.closest('.suggestion-item');
  if (!item) return;

  const lat = Number(item.dataset.lat);
  const lon = Number(item.dataset.lon);
  const label = item.dataset.label || '';

  if (searchInputEl && label) {
    searchInputEl.value = label;
  }
  hideMapSearchSuggestions();

  initMap();
  if (map && Number.isFinite(lat) && Number.isFinite(lon)) {
    map.setView([lat, lon], 16);
  }
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.search-bar')) {
    hideMapSearchSuggestions();
  }
});

searchInputEl?.addEventListener('input', (e) => {
  currentSearchQuery = e.target.value;

  if (activeTabName === 'map-tab') {
    const query = currentSearchQuery.trim();
    clearTimeout(mapSearchDebounceTimer);

    if (query.length < 2) {
      hideMapSearchSuggestions();
      return;
    }

    mapSearchDebounceTimer = setTimeout(async () => {
      try {
        const results = await searchLocalAddresses(query);
        if (searchInputEl.value.trim() === query && activeTabName === 'map-tab') {
          renderMapSearchSuggestions(results);
        }
      } catch {
        hideMapSearchSuggestions();
      }
    }, 250);
    return;
  }

  hideMapSearchSuggestions();

  if (activeTabName === 'drivers-tab') {
    applyDriversView();
    return;
  }

  if (activeTabName === 'reports-tab') {
    renderReportsGrid();
    return;
  }

  const query = currentSearchQuery.trim().toLowerCase();
  const baseList =
    currentOrderFilter === 'all'
      ? allOrders
      : allOrders.filter((o) => o.status === currentOrderFilter);

  const searched = query
    ? baseList.filter(
        (o) =>
          String(o.id).includes(query) ||
          o.pickupAddress.toLowerCase().includes(query) ||
          o.dropoffAddress.toLowerCase().includes(query)
      )
    : baseList;

  renderOrdersList(searched, 'all');
});

initOrderPricing(() => allOrders);
initDriverDispatch(refreshAllData);

document.getElementById('open-new-order-btn').addEventListener('click', () => {
  if (activeTabName === 'drivers-tab') {
    newDriverTags = [];
    selectedNewDriverPhoto = DEFAULT_DRIVER_PHOTO;
    syncTagButtonsState('add', newDriverTags);
    const previewImg = document.getElementById('add-driver-photo-preview');
    const fileNameEl = document.getElementById('add-driver-photo-name');
    if (previewImg) previewImg.src = DEFAULT_DRIVER_PHOTO;
    if (fileNameEl) fileNameEl.textContent = 'Системне фото';
    document.getElementById('add-driver-modal').classList.remove('hidden');
    return;
  }

  if (activeTabName === 'reports-tab') {
    syncReportDateFieldsForType();
    syncDriverSelectVisibilityForReportType();
    document.getElementById('generate-report-modal')?.classList.remove('hidden');
    return;
  }

  selectedOrderTags = [];
  document.querySelectorAll('.order-tag-btn.active').forEach((b) => b.classList.remove('active'));
  setFocusedTrackingOrder(null);
  activeTrackedDriverId = null;
  resetOrderRouteState();
  if (map) {
    clearOrderRouteFromMap(map);
    updateMapMarkers();
  }
  renderBottomActiveOrders(allOrders, null);
  updateOrderPricePreview(allOrders);
  document.getElementById('new-order-modal').classList.remove('hidden');
});

document.getElementById('new-order-form').addEventListener('submit', async (e) => {
  e.preventDefault();

  const clientPhone = document.getElementById('order-client-phone')?.value.trim() || '';
  const digitsOnlyPhone = clientPhone.replace(/\D/g, '');
  if (!clientPhone || digitsOnlyPhone.length < 9) {
    return showAlert(
      'ВКАЖІТЬ ТЕЛЕФОН КЛІЄНТА',
      'Без номера телефону клієнта створити замовлення неможливо.'
    );
  }

  const pickupAddress = document.getElementById('order-pickup').value.trim();
  const dropoffAddress = document.getElementById('order-dropoff').value.trim();
  const comment = document.getElementById('order-comment')?.value.trim() || '';
  const { pickupCoords, dropoffCoords } = getSelectedRouteCoords();

  if (!hasHouseOrSpecificPoint(pickupAddress, Boolean(pickupCoords))) {
    return showAlert(
      'УТОЧНІТЬ АДРЕСУ ПОДАЧІ',
      'Оберіть конкретний номер будинку або точку — не лише назву вулиці.'
    );
  }

  if (!hasHouseOrSpecificPoint(dropoffAddress, Boolean(dropoffCoords))) {
    return showAlert(
      'УТОЧНІТЬ АДРЕСУ ПРИЗНАЧЕННЯ',
      'Оберіть конкретний номер будинку або точку призначення — не лише назву вулиці.'
    );
  }

  setFocusedTrackingOrder(null);
  activeTrackedDriverId = null;

  for (const drv of allDrivers) {
    if (isDemoDriverId(drv.id) && Number.isFinite(Number(drv.lat)) && Number.isFinite(Number(drv.lng))) {
      try {
        await apiRequest(`/drivers/${drv.id}/location`, 'PATCH', {
          lat: Number(drv.lat),
          lng: Number(drv.lng),
          source: 'demo',
        });
      } catch {
        // Продовжуємо створення замовлення
      }
    }
  }

  try {
    const data = await apiRequest('/orders', 'POST', {
      clientPhone,
      comment,
      tags: [...selectedOrderTags],
      pickupAddress,
      dropoffAddress,
      pickupLat: pickupCoords?.lat,
      pickupLng: pickupCoords?.lon,
      dropoffLat: dropoffCoords?.lat,
      dropoffLng: dropoffCoords?.lon,
      distanceKm: parseFloat(document.getElementById('order-distance').value) || 5.0,
      tariff: document.querySelector('input[name="tariff"]:checked').value,
    });

    closeAllModals();
    document.getElementById('new-order-form').reset();
    selectedOrderTags = [];
    document.querySelectorAll('.order-tag-btn.active').forEach((b) => b.classList.remove('active'));
    resetOrderRouteState();
    updateOrderPricePreview(allOrders);
    await openDriverMatchModal(data, allDrivers);
    await refreshAllData();
  } catch (err) {
    closeAllModals();
    resetOrderRouteState();
    if (map) {
      clearOrderRouteFromMap(map);
    }
    showAlert(
      'ВСІ МАШИНИ ЗАЙНЯТІ',
      err.message ||
        'На жаль, вільних автомобілів у вибраному радіусі не знайдено. Спробуйте розширити пошук або змінити тариф.'
    );
    await refreshAllData();
  }
});

document.getElementById('add-driver-form').addEventListener('submit', async (e) => {
  e.preventDefault();

  const fullName = document.getElementById('driver-name').value.trim();
  const phone = document.getElementById('driver-phone').value.trim();
  const carModel = document.getElementById('driver-car').value.trim();
  const carNumber = document.getElementById('driver-plate').value.trim();
  const carClass = document.getElementById('driver-class').value;
  const shiftStatus = document.getElementById('driver-shift-status').value;
  const tags = normalizeDriverTags(newDriverTags);
  const photoUrl = selectedNewDriverPhoto || DEFAULT_DRIVER_PHOTO;

  const fallbackId = getNextDriverId(allDrivers);
  const backendStatus =
    shiftStatus === 'busy'
      ? 'busy'
      : shiftStatus === 'off_today'
      ? 'offline'
      : 'available';

  const payload = {
    fullName,
    phone,
    carModel,
    carNumber,
    carClass,
    tariff: carClass,
    status: backendStatus,
    shiftStatus,
    onShift: shiftStatus === 'on_shift' || shiftStatus === 'available' || shiftStatus === 'busy',
    tags,
    photoUrl,
  };

  let createdRecord;
  try {
    const created = await apiRequest('/drivers', 'POST', payload);
    const serverId = Number(created?.id);
    const validId =
      Number.isInteger(serverId) && serverId >= 3 && serverId < 1_000_000_000
        ? serverId
        : fallbackId;

    createdRecord = enrichDriverRecord({
      ...payload,
      ...(created && typeof created === 'object' ? created : {}),
      id: validId,
      photoUrl: created?.photoUrl || photoUrl,
      tags: created?.tags?.length ? created.tags : tags,
      shiftStatus: created?.shiftStatus || shiftStatus,
    });
  } catch {
    createdRecord = enrichDriverRecord({
      ...payload,
      id: fallbackId,
      rating: '5.0',
    });
  }

  allDrivers = [...allDrivers.filter((d) => Number(d.id) !== Number(createdRecord.id)), createdRecord];
  saveStoredDrivers(allDrivers);

  newDriverTags = [];
  selectedNewDriverPhoto = DEFAULT_DRIVER_PHOTO;
  syncTagButtonsState('add', newDriverTags);
  const previewImg = document.getElementById('add-driver-photo-preview');
  const fileNameEl = document.getElementById('add-driver-photo-name');
  if (previewImg) previewImg.src = DEFAULT_DRIVER_PHOTO;
  if (fileNameEl) fileNameEl.textContent = 'Системне фото';

  document.getElementById('add-driver-form').reset();
  syncLatestDriversCoords(allDrivers);
  updateMapMarkers(allDrivers);
  applyDriversView();
  closeAllModals();
  showAlert('УСПІШНО', `Нового водія додано до реєстру автопарку (ID: ${createdRecord.id}).`);
});

const DEFAULT_REPORTS_ARCHIVE = [
  {
    id: 1,
    title: 'Фінансовий звіт за зміну',
    createdAt: new Date().toLocaleDateString('uk-UA'),
    type: 'financial',
    typeLabel: 'фінансовий',
    subjectLabel: 'Усі зміни',
    format: 'pdf',
    formatLabel: 'PDF',
  },
  {
    id: 2,
    title: 'Операційний журнал поїздок',
    createdAt: new Date().toLocaleDateString('uk-UA'),
    type: 'operational',
    typeLabel: 'операційний',
    subjectLabel: 'Усі поїздки',
    format: 'xlsx',
    formatLabel: 'Excel',
  },
  {
    id: 3,
    title: 'Звіт роботи диспетчера за зміну',
    createdAt: new Date().toLocaleDateString('uk-UA'),
    type: 'dispatcher',
    typeLabel: 'диспетчерський',
    subjectLabel: 'Диспетчер зміни',
    format: 'pdf',
    formatLabel: 'PDF',
  },
  {
    id: 4,
    title: 'Звіт по тарифах та автопарку',
    createdAt: new Date().toLocaleDateString('uk-UA'),
    type: 'operational',
    typeLabel: 'автопарк і тарифи',
    subjectLabel: 'Усі класи авто',
    format: 'xlsx',
    formatLabel: 'Excel',
  },
];

function loadReportsArchive() {
  try {
    const raw = localStorage.getItem(REPORTS_ARCHIVE_STORAGE_KEY);
    if (!raw) return [...DEFAULT_REPORTS_ARCHIVE];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [...DEFAULT_REPORTS_ARCHIVE];
  } catch {
    return [...DEFAULT_REPORTS_ARCHIVE];
  }
}

function saveReportsArchive(list) {
  try {
    localStorage.setItem(REPORTS_ARCHIVE_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ігноруємо помилку сховища
  }
}

let reportsList = loadReportsArchive();
let currentReportFilter = 'all';

function populateReportDriversSelect() {
  const select = document.getElementById('report-driver-select');
  if (!select) return;

  const options = ['<option value="all">Усі водії</option>'];
  for (const d of allDrivers) {
    options.push(`<option value="${d.id}">${d.fullName} (${d.carNumber || d.carModel || ''})</option>`);
  }
  select.innerHTML = options.join('');
}

function syncReportDateFieldsForType() {
  const typeVal = document.getElementById('report-type-select')?.value;
  const singleDateEl = document.getElementById('report-single-date');
  const startEl = document.getElementById('report-start');
  const endEl = document.getElementById('report-end');
  const dashEl = document.querySelector('#generate-report-modal .gen-dash');
  const isSingleDayShift = typeVal === 'driver_shift' || typeVal === 'dispatcher_shift';

  singleDateEl?.classList.toggle('hidden', !isSingleDayShift);
  startEl?.classList.toggle('hidden', isSingleDayShift);
  endEl?.classList.toggle('hidden', isSingleDayShift);
  dashEl?.classList.toggle('hidden', isSingleDayShift);
}

function syncDriverSelectVisibilityForReportType() {
  const typeVal = document.getElementById('report-type-select')?.value;
  const driverRow = document.getElementById('report-driver-row');
  if (!driverRow) return;
  const needsDriver = typeVal === 'driver_shift' || typeVal === 'driver_month';
  driverRow.classList.toggle('hidden', !needsDriver);
  if (needsDriver) {
    populateReportDriversSelect();
  }
}

function renderReportsGrid(items = reportsList) {
  const grid = document.getElementById('reports-grid');
  if (!grid) return;

  const q = currentSearchQuery.trim().toLowerCase();

  const filtered = items.filter((r) => {
    const matchesCategory =
      currentReportFilter === 'all' ||
      r.type === currentReportFilter ||
      (currentReportFilter === 'driver' && (r.type === 'driver_shift' || r.type === 'driver_month')) ||
      (currentReportFilter === 'dispatcher' && r.type === 'dispatcher');

    if (!matchesCategory) return false;

    if (q) {
      const haystack = [
        r.title,
        r.typeLabel,
        r.formatLabel,
        r.subjectLabel,
        r.createdAt,
        r.startDate,
        r.endDate,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  if (!filtered.length) {
    grid.innerHTML = `<div class="empty-state">Звітів за заданим фільтром або пошуком не знайдено.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map(
      (r) => `
      <div class="report-figma-card">
        <div>
          <div class="report-card-title">${r.title}</div>
          <div class="report-card-meta">
            <div><em>Дата створення:</em> ${r.createdAt}</div>
            <div>Тип (${r.typeLabel})</div>
            ${r.subjectLabel ? `<div>Об'єкт: ${r.subjectLabel}</div>` : ''}
            ${r.startDate || r.endDate ? `<div>Період: ${r.startDate || '—'} — ${r.endDate || '—'}</div>` : ''}
            <div>Формат (${r.formatLabel})</div>
          </div>
        </div>
        <div class="report-card-footer">
          <button
            type="button"
            class="btn-download-report"
            data-report-id="${r.id}"
            data-report-type="${r.type || ''}"
            data-format="${r.format}"
            data-driver-id="${r.driverId || ''}"
            data-start="${r.startDate || ''}"
            data-end="${r.endDate || ''}"
          >ЗАВАНТАЖИТИ</button>
        </div>
      </div>
    `
    )
    .join('');
}

document.querySelectorAll('.report-filter-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.report-filter-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentReportFilter = btn.dataset.reportType;
    renderReportsGrid();
  });
});

document.getElementById('report-type-select')?.addEventListener('change', () => {
  syncReportDateFieldsForType();
  syncDriverSelectVisibilityForReportType();
});

document.getElementById('open-generate-report-btn')?.addEventListener('click', () => {
  syncReportDateFieldsForType();
  syncDriverSelectVisibilityForReportType();
  document.getElementById('generate-report-modal')?.classList.remove('hidden');
});

document.getElementById('generate-report-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const typeVal = document.getElementById('report-type-select').value;
  const singleDate = document.getElementById('report-single-date')?.value || '';
  const isSingleDayShift = typeVal === 'driver_shift' || typeVal === 'dispatcher_shift';
  const start = isSingleDayShift ? singleDate : document.getElementById('report-start').value;
  const end = isSingleDayShift ? singleDate : document.getElementById('report-end').value;
  const driverId = document.getElementById('report-driver-select')?.value || 'all';
  const selectedDriver =
    driverId !== 'all' ? allDrivers.find((d) => Number(d.id) === Number(driverId)) : null;

  const savedUser = JSON.parse(localStorage.getItem('user') || 'null');
  const dispatcherName =
    savedUser?.fullName || [savedUser?.surname, savedUser?.name].filter(Boolean).join(' ') || 'Диспетчер зміни';

  const reportMetaMap = {
    driver_shift: {
      title: selectedDriver
        ? `Звіт роботи водія за зміну — ${selectedDriver.fullName}`
        : 'Звіт роботи водія за зміну',
      typeLabel: 'робота водія за зміну',
      subjectLabel: selectedDriver ? `${selectedDriver.fullName} (${selectedDriver.carNumber || ''})` : 'Усі водії',
      format: 'pdf',
      formatLabel: 'PDF',
    },
    driver_month: {
      title: selectedDriver
        ? `Звіт роботи водія за місяць — ${selectedDriver.fullName}`
        : 'Звіт роботи водія за місяць',
      typeLabel: 'робота водія за місяць',
      subjectLabel: selectedDriver ? `${selectedDriver.fullName} (${selectedDriver.carNumber || ''})` : 'Усі водії',
      format: 'xlsx',
      formatLabel: 'Excel',
    },
    dispatcher_shift: {
      title: `Звіт роботи диспетчера — ${dispatcherName}`,
      typeLabel: 'звіт диспетчера',
      subjectLabel: dispatcherName,
      format: 'pdf',
      formatLabel: 'PDF',
    },
    financial: {
      title: 'Фінансовий звіт за період',
      typeLabel: 'фінансовий',
      subjectLabel: 'Фінанси та виручка',
      format: 'pdf',
      formatLabel: 'PDF',
    },
    operational: {
      title: 'Операційний журнал поїздок',
      typeLabel: 'операційний',
      subjectLabel: 'Журнал заявок і поїздок',
      format: 'xlsx',
      formatLabel: 'Excel',
    },
    tariffs_fleet: {
      title: 'Звіт по тарифах та автопарку',
      typeLabel: 'тарифи та автопарк',
      subjectLabel: 'Класи авто і теги водіїв',
      format: 'xlsx',
      formatLabel: 'Excel',
    },
  };

  const meta = reportMetaMap[typeVal] || reportMetaMap.financial;

  const newReport = {
    id: Date.now(),
    title: meta.title,
    createdAt: new Date().toLocaleDateString('uk-UA'),
    type: typeVal,
    typeLabel: meta.typeLabel,
    subjectLabel: meta.subjectLabel,
    driverId: driverId !== 'all' ? driverId : '',
    format: meta.format,
    formatLabel: meta.formatLabel,
    startDate: start,
    endDate: end,
  };

  reportsList.unshift(newReport);
  saveReportsArchive(reportsList);
  closeAllModals();
  renderReportsGrid();
  showAlert('ЗВІТ СФОРМОВАНО', 'Новий звіт додано до архіву диспетчера.');
});

document.body.addEventListener('click', (e) => {
  const dlBtn = e.target.closest('.btn-download-report');
  if (!dlBtn) return;

  const format = dlBtn.dataset.format;
  const start = dlBtn.dataset.start;
  const end = dlBtn.dataset.end;
  const reportType = dlBtn.dataset.reportType;
  const driverId = dlBtn.dataset.driverId;

  const params = new URLSearchParams();
  if (start && end) {
    params.set('startDate', start);
    params.set('endDate', end);
  }
  if (reportType) params.set('reportType', reportType);
  if (driverId) params.set('driverId', driverId);

  const query = params.toString() ? `?${params.toString()}` : '';
  window.open(`${API_URL}/reports/${format}${query}`, '_blank');
});

renderReportsGrid();

function bindProfileCityChange() {
  document.getElementById('profile-btn')?.addEventListener('click', () => {
    setTimeout(() => {
      const cityEl = document.getElementById('profile-city');
      if (!cityEl || cityEl.dataset.cityEditBound === '1') return;
      cityEl.dataset.cityEditBound = '1';
      cityEl.style.cursor = 'pointer';
      cityEl.title = 'Натисніть, щоб змінити місто';

      cityEl.addEventListener('click', async (e) => {
        e.stopPropagation();
        const savedUser = JSON.parse(localStorage.getItem('user') || '{}');
        const currentCity = cityEl.textContent.trim() || 'Київ';
        const nextCity = window.prompt('Вкажіть місто для роботи карти та пошуку адрес:', currentCity);
        if (!nextCity || !nextCity.trim()) return;

        const cleanCity = nextCity.trim();
        cityEl.textContent = cleanCity;

        const updatedUser = { ...savedUser, city: cleanCity };
        localStorage.setItem('user', JSON.stringify(updatedUser));
        renderDispatcherProfileCard(updatedUser);
        await centerMapOnCity(cleanCity);

        try {
          await apiRequest('/auth/profile', 'PATCH', { city: cleanCity });
        } catch {
          // Місто вже збережено локально
        }
      });
    }, 0);
  });
}

bindProfileCityChange();

document.body.addEventListener('click', async (e) => {
  const gpsBtn = e.target.closest('.connect-driver-gps-btn');
  if (!gpsBtn) return;

  const clickedId = Number(gpsBtn.dataset.id);
  const localDriver = allDrivers.find((d) => Number(d.id) === clickedId);
  if (!localDriver) return;

  let targetDriver = { ...localDriver, id: clickedId };

  if (!isDemoDriverId(clickedId)) {
    try {
      const serverDrivers = await apiRequest('/drivers');
      const exactServerMatch = serverDrivers.find((sd) => Number(sd.id) === clickedId);
      if (exactServerMatch) {
        targetDriver = { ...localDriver, ...exactServerMatch, id: clickedId };
      }
    } catch {
      // Працюємо з локальними даними обраного водія
    }
  }

  const enriched = enrichDriverRecord(targetDriver);
  const gpsActive = hasFreshRealGpsSignal(enriched);
  const endpointPath = `/api/drivers/${clickedId}/location`;
  const baseServerUrl = API_URL.replace(/\/api\/?$/, '');
  const fullOwnTracksUrl = `${baseServerUrl}${endpointPath}`;

  showAlert('ПОСИЛАННЯ OWNTRACKS', '');

  const alertMsgEl = document.getElementById('alert-message');
  if (alertMsgEl) {
    alertMsgEl.style.wordBreak = 'break-word';
    if (isDemoDriverId(clickedId)) {
      alertMsgEl.innerHTML =
        `Демо-водій: <strong>${enriched.fullName}</strong> (ID: <strong>${clickedId}</strong>)<br>` +
        `Координати генеруються автоматично в місті диспетчера.`;
    } else {
      alertMsgEl.innerHTML =
        `Водій: <strong>${enriched.fullName}</strong> (ID: <strong>${clickedId}</strong>)<br>` +
        `Постійний URL для OwnTracks: <code>${fullOwnTracksUrl}</code><br>` +
        `Статус зараз: <strong>${gpsActive ? 'На зміні (сигнал активний)' : 'Не на зміні (очікує підключення водія)'}</strong>`;
    }
  }
});

const savedUser = localStorage.getItem('user');
if (savedUser) {
  initWorkspace(JSON.parse(savedUser));
}