import { apiRequest } from './api.js';
import { startDriverTracking } from './driver-dispatch.js';
import { updateLiveDriverMarker } from './map-order-interactive.js';

const CITY_CENTERS = {
  'кривий ріг': [47.9105, 33.3918],
  'київ': [50.4501, 30.5234],
  'львів': [49.8397, 24.0297],
  'дніпро': [48.4647, 35.0462],
  'одеса': [46.4825, 30.7233],
  'харків': [49.9935, 36.2304],
};

export function isDemoDriverId(driverId) {
  const id = Number(driverId);
  return id === 1 || id === 2;
}

export async function resetStaleDemoDriversStatus(drivers = [], activeOrders = []) {
  const activeDriverIds = new Set(
    (Array.isArray(activeOrders) ? activeOrders : [])
      .filter((o) => o && o.status === 'active' && o.driverId)
      .map((o) => Number(o.driverId))
  );

  const list = Array.isArray(drivers) ? drivers : [];
  let changed = false;

  const updated = await Promise.all(
    list.map(async (drv) => {
      if (!isDemoDriverId(drv?.id)) return drv;

      const id = Number(drv.id);
      if (activeDriverIds.has(id)) return drv;

      const isStuckBusy =
        drv.status === 'busy' ||
        drv.status === 'on_order' ||
        drv.shiftStatus === 'busy';

      if (!isStuckBusy) return drv;

      changed = true;
      const payload = {
        status: 'available',
        shiftStatus: 'available',
        onShift: true,
      };

      try {
        await apiRequest(`/drivers/${id}`, 'PATCH', payload);
      } catch {
        // Продовжуємо локально, якщо запит тимчасово не пройшов
      }

      return {
        ...drv,
        ...payload,
      };
    })
  );

  return { updated, changed };
}

export async function resolveDispatcherCityCenter(cityName) {
  const clean = String(cityName || '').trim().toLowerCase();
  if (clean) {
    for (const [key, coords] of Object.entries(CITY_CENTERS)) {
      if (clean.includes(key)) {
        return coords;
      }
    }
    try {
      const res = await fetch(
        `https://photon.komoot.io/api/?q=${encodeURIComponent(cityName.trim())}&limit=1`
      );
      const data = await res.json();
      const coords = data?.features?.[0]?.geometry?.coordinates;
      if (Array.isArray(coords) && coords.length >= 2) {
        const lon = Number(coords[0]);
        const lat = Number(coords[1]);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          return [lat, lon];
        }
      }
    } catch {
      // Використовуємо резервний центр міста
    }
  }
  return CITY_CENTERS['кривий ріг'];
}

export function archiveStalePendingOrders(orders, maxAgeHours = 1) {
  const cutoffMs = maxAgeHours * 60 * 60 * 1000;
  const now = Date.now();

  return orders.map((o) => {
    if (o.status !== 'pending' || !o.createdAt) return o;
    const createdMs = new Date(o.createdAt).getTime();
    if (Number.isFinite(createdMs) && now - createdMs > cutoffMs) {
      return { ...o, status: 'cancelled' };
    }
    return o;
  });
}

export function generateDemoDriverCoords(driver, cityCenter = CITY_CENTERS['кривий ріг'], stepIndex = 0) {
  const id = Number(driver?.id) === 2 ? 2 : 1;
  const baseLat = Number(cityCenter?.[0]) || CITY_CENTERS['кривий ріг'][0];
  const baseLng = Number(cityCenter?.[1]) || CITY_CENTERS['кривий ріг'][1];

  const existingLat = Number(driver?.lat);
  const existingLng = Number(driver?.lng);
  const hasExistingInCity =
    Number.isFinite(existingLat) &&
    Number.isFinite(existingLng) &&
    existingLat !== 0 &&
    existingLng !== 0 &&
    Math.abs(existingLat - baseLat) < 0.25 &&
    Math.abs(existingLng - baseLng) < 0.25;

  const angle = stepIndex * 0.65 + id * 1.4;
  const radius = id === 1 ? 0.008 : 0.012;

  if (!hasExistingInCity) {
    return {
      lat: baseLat + Math.cos(angle) * radius,
      lng: baseLng + Math.sin(angle) * radius,
    };
  }

  return {
    lat: existingLat + (Math.random() - 0.5) * 0.0012,
    lng: existingLng + (Math.random() - 0.5) * 0.0016,
  };
}

export function startDemoDriversLiveLoop({
  getDrivers,
  getCityCenter,
  getActiveOrders = () => [],
  onTick,
  intervalMs = 4000,
}) {
  let stepIndex = 0;

  const tick = async () => {
    stepIndex += 1;
    const center = await getCityCenter();
    let drivers = getDrivers();

    const resetResult = await resetStaleDemoDriversStatus(drivers, getActiveOrders());
    if (resetResult.changed) {
      drivers = resetResult.updated;
    }

    let changed = resetResult.changed;

    const updatedDrivers = await Promise.all(
      drivers.map(async (drv) => {
        if (!isDemoDriverId(drv.id)) return drv;

        const activeDriverIds = new Set(
          (Array.isArray(getActiveOrders()) ? getActiveOrders() : [])
            .filter((o) => o && o.status === 'active' && o.driverId)
            .map((o) => Number(o.driverId))
        );

        const isBusy =
          activeDriverIds.has(Number(drv.id)) ||
          drv.status === 'busy' ||
          drv.status === 'on_order' ||
          drv.shiftStatus === 'busy';

        if (isBusy) return drv;

        const coords = generateDemoDriverCoords(drv, center, stepIndex);
        changed = true;

        try {
          await apiRequest(`/drivers/${drv.id}/location`, 'PATCH', {
            lat: coords.lat,
            lng: coords.lng,
            source: 'demo',
          });
        } catch {
          // Продовжуємо локально
        }

        return {
          ...drv,
          status: 'available',
          shiftStatus: 'available',
          onShift: true,
          lat: coords.lat,
          lng: coords.lng,
          locationSource: 'demo',
        };
      })
    );

    if (changed && typeof onTick === 'function') {
      onTick(updatedDrivers, center);
    }
  };

  tick();
  const timerId = setInterval(tick, intervalMs);
  return () => clearInterval(timerId);
}

export async function setDemoDriverStatus(driverId, status = 'available') {
  if (!isDemoDriverId(driverId)) return null;

  const isOffline = status === 'offline';
  const isBusy = status === 'busy';
  const payload = {
    status: isOffline ? 'offline' : isBusy ? 'busy' : 'available',
    shiftStatus: isOffline ? 'off_today' : isBusy ? 'busy' : 'available',
    onShift: !isOffline,
  };

  try {
    await apiRequest(`/drivers/${driverId}`, 'PATCH', payload);
  } catch {
    // Продовжуємо локально
  }

  return payload;
}

export async function startDemoOrderSimulation(order, driver, onTick, hooks = {}) {
  if (!isDemoDriverId(driver?.id)) return;

  // Автоматичне підтвердження прийняття замовлення демо-водієм ("+")
  if (typeof hooks.onDriverAccepted === 'function') {
    await hooks.onDriverAccepted(order, driver);
  }

  let pickupConfirmed = false;

  await startDriverTracking(order, driver, async (updatedDriver, info) => {
    if (info?.phase === 'to_dropoff' && !pickupConfirmed) {
      pickupConfirmed = true;
      if (typeof hooks.onPassengerBoarded === 'function') {
        await hooks.onPassengerBoarded(order, updatedDriver, info);
      }
    }

    if (typeof onTick === 'function') {
      await onTick(updatedDriver, info);
    }
  });
}

export async function runDemoDriverOrderTracking({
  order,
  driver,
  map,
  allOrders,
  latestDriverCoordsById,
  getFocusedTrackingOrder,
  setFocusedTrackingOrder,
  setActiveTrackedDriverId,
  renderBottomActiveOrders,
  updateMapMarkers,
  refreshAllData,
  onDriverEvent,
}) {
  if (!isDemoDriverId(driver?.id)) return;

  await startDemoOrderSimulation(
    order,
    driver,
    async (updatedDriver, info) => {
      order.tripStage = info.stage;
      order.tripStageLabel = info.stageLabel;

      const uLat = Number(updatedDriver.lat);
      const uLng = Number(updatedDriver.lng);
      const prevDriver = latestDriverCoordsById.get(Number(updatedDriver.id)) || driver;

      latestDriverCoordsById.set(Number(updatedDriver.id), {
        ...prevDriver,
        lat: Number.isFinite(uLat) ? uLat : prevDriver.lat,
        lng: Number.isFinite(uLng) ? uLng : prevDriver.lng,
        locationSource: 'demo',
      });

      renderBottomActiveOrders(allOrders, getFocusedTrackingOrder());

      if (Number(getFocusedTrackingOrder()) === Number(order.id) && map && info?.isFocused) {
        updateLiveDriverMarker(
          map,
          updatedDriver,
          `${info.phaseLabel}<br>${info.traffic.label}`
        );
      } else if (map && !getFocusedTrackingOrder()) {
        updateMapMarkers();
      }

      if (info?.phase === 'completed') {
        setActiveTrackedDriverId(null);
        setFocusedTrackingOrder(null);
        await refreshAllData();
      }
    },
    {
      onDriverAccepted: async (ord, drv) => {
        if (typeof onDriverEvent === 'function') {
          onDriverEvent(ord.id, 'Водій (+)', 'Замовлення прийнято автоматично (демо), виїжджаю на подачу.');
        }
      },
      onPassengerBoarded: async (ord, drv) => {
        if (typeof onDriverEvent === 'function') {
          onDriverEvent(ord.id, 'Водій (+)', 'Пасажир сів в авто (демо), їдемо до місця призначення.');
        }
      },
    }
  );
}