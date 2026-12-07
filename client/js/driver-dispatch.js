import { apiRequest } from './api.js';
import { showAlert, closeAllModals } from './ui.js';
import {
  showCandidateOnMap,
  clearOrderRouteFromMap,
  fetchOptimalRoadRoute,
  setDispatchPolylineCoords,
  showOrderAndDriverOnMap,
  updateLiveDriverMarker,
  getDispatcherCity,
  getCityCenter,
  searchLocalAddresses,
} from './map-order-interactive.js';
import { isDemoDriverId, startDemoOrderSimulation } from './demo-mode.js';

let pendingOrderData = null;
let candidatePool = [];
let candidatePoolIndex = 0;
let currentCandidateDriver = null;
let rejectedDriverIds = [];
let activeChatOrderId = null;
let focusedOrderId = null;
let reopenMatchModalAfterAlert = false;
const chatMessagesByOrder = {};

const orderRunStates = new Map();
const trackingTimersByOrder = new Map();
let onDataChangedCallback = null;
let onDriverReplyCallback = null;
const notifiedPickupArrivalOrders = new Set();
const notifiedTripCompleteOrders = new Set();

export function setDriverReplyHandler(handler) {
  onDriverReplyCallback = typeof handler === 'function' ? handler : null;
}

export function pushOrderChatMessage(orderId, sender, text) {
  if (orderId == null) return;
  const id = Number(orderId);
  const time = new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  chatMessagesByOrder[id] = chatMessagesByOrder[id] || [];
  chatMessagesByOrder[id].push({ sender, text, time });
  if (Number(activeChatOrderId) === id) {
    renderChatMessages();
  }
}

function calcDistanceMeters(lat1, lng1, lat2, lng2) {
  const aLat = Number(lat1);
  const aLng = Number(lng1);
  const bLat = Number(lat2);
  const bLng = Number(lng2);
  if (!Number.isFinite(aLat) || !Number.isFinite(aLng) || !Number.isFinite(bLat) || !Number.isFinite(bLng)) {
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

function bindReopenMatchModalAfterAlert() {
  const alertModal =
    document.getElementById('alert-modal') || document.querySelector('.alert-modal, [id*="alert"]');
  const confirmBtn =
    alertModal?.querySelector('button.btn-primary, button[id*="confirm"], button[id*="ok"], button') ||
    document.querySelector('#alert-confirm-btn, .alert-ok-btn');

  if (!confirmBtn || confirmBtn.dataset.reopenBound === '1') return;
  confirmBtn.dataset.reopenBound = '1';

  confirmBtn.addEventListener('click', () => {
    if (!reopenMatchModalAfterAlert) return;
    reopenMatchModalAfterAlert = false;
    setTimeout(() => {
      if (pendingOrderData && currentCandidateDriver) {
        renderMatchedDriverModal();
      }
    }, 0);
  });
}

export function setFocusedTrackingOrder(orderId) {
  focusedOrderId = orderId ? Number(orderId) : null;
}

export function getFocusedTrackingOrder() {
  return focusedOrderId;
}

export function getOrderTrackingSnapshot(orderId) {
  return orderRunStates.get(Number(orderId)) || null;
}

function rankCandidates(list) {
  return [...list].sort((a, b) => {
    const scoreDiff = Number(b?.matchScore ?? 0) - Number(a?.matchScore ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return Number(a?.distanceKm ?? Infinity) - Number(b?.distanceKm ?? Infinity);
  });
}

function buildRankedCandidatePool(orderResponse) {
  const rawList = [];

  if (Array.isArray(orderResponse?.candidates) && orderResponse.candidates.length > 0) {
    rawList.push(...orderResponse.candidates);
  } else if (orderResponse?.matchedDriver) {
    rawList.push(orderResponse.matchedDriver);
  }

  const seenIds = new Set();
  const uniqueList = rawList.filter((item) => {
    const id = Number(item?.driver?.id);
    if (!id || seenIds.has(id)) return false;
    seenIds.add(id);
    return true;
  });

  return rankCandidates(uniqueList);
}

function calcProximityMatchPercent(fromLat, fromLng, toLat, toLng) {
  if (!fromLat || !fromLng || !toLat || !toLng) return 0;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(toLat - fromLat);
  const dLng = toRad(toLng - fromLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(fromLat)) * Math.cos(toRad(toLat)) * Math.sin(dLng / 2) ** 2;
  const distKm = 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.max(0, Math.min(100, Math.round(100 - distKm * 3)));
}

export function findEligibleFinishingDriver(order, drivers = []) {
  const pLat = Number(order?.pickupLat);
  const pLng = Number(order?.pickupLng);
  if (!pLat || !pLng) return null;

  for (const [, state] of orderRunStates.entries()) {
    if (!state || state.remainingMinutes > 3) continue;

    const lastCoord = state.pathCoords?.[state.pathCoords.length - 1] || [state.curLat, state.curLng];
    const endLat = Number(lastCoord[0]);
    const endLng = Number(lastCoord[1]);
    const matchPercent = calcProximityMatchPercent(endLat, endLng, pLat, pLng);

    if (matchPercent >= 85) {
      const drv = drivers.find((d) => Number(d.id) === Number(state.driverId));
      return {
        driver: drv || { id: state.driverId, lat: endLat, lng: endLng },
        matchScore: matchPercent,
        etaAfterFinishMin: Number(state.remainingMinutes.toFixed(1)),
      };
    }
  }
  return null;
}

export async function analyzeTrafficFactor(params = {}) {
  const { lat, lng, distanceKm = 3, baseDurationMin = 6, now = new Date() } = params;

  try {
    const query = new URLSearchParams({
      ...(lat != null ? { lat: String(lat) } : {}),
      ...(lng != null ? { lng: String(lng) } : {}),
      distanceKm: String(distanceKm),
      baseDurationMin: String(baseDurationMin),
    });
    const data = await apiRequest(`/traffic?${query.toString()}`);
    if (data && typeof data.multiplier === 'number') {
      return {
        multiplier: data.multiplier,
        label: data.label || 'Дані про трафік оновлено',
        adjustedDurationMin: data.adjustedDurationMin,
      };
    }
  } catch {
    // Резервний розрахунок
  }

  const hour = now.getHours() + now.getMinutes() / 60;
  if (hour >= 7.5 && hour <= 9.5) {
    return { multiplier: 1.4, label: 'Ранкова година пік (1.4x)' };
  }
  if (hour >= 17.0 && hour <= 19.5) {
    return { multiplier: 1.45, label: 'Вечірня година пік (1.45x)' };
  }
  if ((hour > 9.5 && hour < 17.0) || (hour > 19.5 && hour <= 22.0)) {
    return { multiplier: 1.15, label: 'Помірний трафік (1.15x)' };
  }
  return { multiplier: 0.95, label: 'Вільні дороги (0.95x)' };
}

async function renderMatchedDriverModal() {
  const bodyEl = document.getElementById('matched-driver-body');
  if (!bodyEl || !pendingOrderData || !currentCandidateDriver) return;

  const d = currentCandidateDriver;
  const order = pendingOrderData.order;
  const baseMin = Math.max(1, (Number(d.distanceKm || 3) / 35) * 60);
  const traffic = await analyzeTrafficFactor({
    lat: d.driver.lat,
    lng: d.driver.lng,
    distanceKm: d.distanceKm,
    baseDurationMin: baseMin,
  });
  const realisticEtaMin = Math.max(
    1,
    Math.ceil(
      traffic.adjustedDurationMin != null
        ? traffic.adjustedDurationMin
        : baseMin * traffic.multiplier
    )
  );

  bodyEl.innerHTML = `
    <div><strong>Водій:</strong> ${d.driver.fullName}</div>
    <div><strong>Авто:</strong> ${d.driver.carModel} (${d.driver.carNumber})</div>
    <div><strong>Рейтинг:</strong> ${d.driver.rating ?? '5.0'}</div>
    <div><strong>Відстань подачі:</strong> ${d.distanceKm} км • <strong>Відповідність:</strong> ${d.matchScore}%</div>
    <div><strong>Трафік:</strong> ${traffic.label}</div>
    <div><strong>Орієнтовна подача:</strong> ~${realisticEtaMin} хв</div>
    <div><strong>Вартість:</strong> ${order.price} грн</div>
    <div><strong>Сповіщення:</strong> Запит на призначення сформовано для водія</div>
  `;

  if (window.taxiMap && order) {
    await showOrderAndDriverOnMap(window.taxiMap, order, d.driver);
    await showCandidateOnMap(
      window.taxiMap,
      d.driver,
      `Трафік: ${traffic.label} • Подача: ~${realisticEtaMin} хв`
    );
  }

  document.getElementById('driver-match-modal').classList.remove('hidden');
}

export async function openDriverMatchModal(orderResponse, drivers = [], excludedIds = []) {
  const order = orderResponse?.order;
  const excludedSet = new Set((Array.isArray(excludedIds) ? excludedIds : []).map(Number));
  let rankedPool = buildRankedCandidatePool(orderResponse).filter(
    (c) => !excludedSet.has(Number(c?.driver?.id))
  );

  // Якщо список кандидатів порожній (наприклад після відмови водія "-"), добираємо вільних водіїв
  if (rankedPool.length === 0 && order && Array.isArray(drivers) && drivers.length > 0) {
    const pLat = Number(order.pickupLat);
    const pLng = Number(order.pickupLng);
    const fallbackCandidates = drivers
      .filter((drv) => {
        const id = Number(drv.id);
        if (excludedSet.has(id)) return false;
        const onShift = drv.onShift === true || drv.shiftStatus === 'available' || drv.status === 'available';
        return onShift && Number.isFinite(Number(drv.lat)) && Number.isFinite(Number(drv.lng));
      })
      .map((drv) => {
        const distMeters = calcDistanceMeters(drv.lat, drv.lng, pLat, pLng);
        const distanceKm = Number.isFinite(distMeters)
          ? Number((distMeters / 1000).toFixed(2))
          : 3.0;
        const matchScore = calcProximityMatchPercent(drv.lat, drv.lng, pLat, pLng);
        return { driver: drv, distanceKm, matchScore };
      });
    rankedPool = rankCandidates(fallbackCandidates);
  }

  if (!orderResponse || rankedPool.length === 0) {
    const finishingCandidate = order ? findEligibleFinishingDriver(order, drivers) : null;

    if (!finishingCandidate) {
      if (window.taxiMap) {
        clearOrderRouteFromMap(window.taxiMap);
      }
      if (order?.id && order?.status === 'pending') {
        try {
          await apiRequest(`/orders/${order.id}`, 'PATCH', { status: 'cancelled' });
        } catch {
          // Ігноруємо помилку оновлення статусу
        }
      }
      showAlert(
        'ВСІ МАШИНИ ЗАЙНЯТІ',
        'На жаль, вільних автомобілів немає, а серед водіїв, які завершують поїздку до 3 хв, немає авто з підходящістю від 85%. Замовлення не прийнято.'
      );
      return;
    }

    rankedPool.push(finishingCandidate);
  }

  pendingOrderData = { ...orderResponse, candidates: rankedPool, matchedDriver: rankedPool[0] };
  candidatePool = rankedPool;
  candidatePoolIndex = 0;
  currentCandidateDriver = candidatePool[0];
  rejectedDriverIds = [...excludedSet];
  renderMatchedDriverModal();
}

export function setActiveChatOrder(orderId) {
  activeChatOrderId = orderId;
  renderChatMessages();
}

function renderChatMessages() {
  const box = document.getElementById('order-chat-messages');
  if (!box || activeChatOrderId === null) return;

  const list = chatMessagesByOrder[activeChatOrderId] || [];
  if (!list.length) {
    box.innerHTML = `<div style="color:#6b7280;">Історія повідомлень для замовлення #${activeChatOrderId} порожня.</div>`;
    return;
  }

  box.innerHTML = list
    .map((m) => `<div><strong>${m.sender}:</strong> ${m.text} <span style="color:#9ca3af;">(${m.time})</span></div>`)
    .join('');
  box.scrollTop = box.scrollHeight;
}

async function resolveDropoffCoords(order) {
  let dLat = Number(order.dropoffLat);
  let dLng = Number(order.dropoffLng);
  if ((!dLat || !dLng) && order.dropoffAddress) {
    try {
      const found = await searchLocalAddresses(order.dropoffAddress);
      if (found.length > 0) {
        dLat = Number(found[0].lat);
        dLng = Number(found[0].lon);
      }
    } catch {
      // Ігноруємо помилку геокодування
    }
  }
  if (!dLat || !dLng) {
    const center = await getCityCenter(getDispatcherCity());
    dLat = center.lat;
    dLng = center.lon;
  }
  return { dLat, dLng };
}

export async function completeOrderAutomaticallyByGps(orderId) {
  const id = Number(orderId);
  if (!id || notifiedTripCompleteOrders.has(id)) return;
  notifiedTripCompleteOrders.add(id);

  stopDriverTracking(id);
  orderRunStates.delete(id);
  notifiedPickupArrivalOrders.delete(id);

  try {
    await apiRequest(`/orders/${id}`, 'PATCH', { status: 'completed' });
  } catch {
    try {
      await apiRequest(`/orders/${id}/complete`, 'PATCH');
    } catch {
      // Оновимо стани через колбек
    }
  }

  if (Number(focusedOrderId) === id) {
    focusedOrderId = null;
    if (window.taxiMap) {
      clearOrderRouteFromMap(window.taxiMap);
    }
  }

  pushOrderChatMessage(
    id,
    'Система',
    'Автомобіль прибув у точку призначення за геолокацією. Поїздку завершено автоматично.'
  );

  if (onDataChangedCallback) {
    await onDataChangedCallback();
  }

  showAlert(
    'ПОЇЗДКУ ЗАВЕРШЕНО',
    `Автомобіль прибув у кінцеву точку за геолокацією. Замовлення #${id} завершено автоматично.`
  );
}

export async function startDriverTracking(order, driver, onTick) {
  if (!order || !driver || order.status === 'completed') return;
  const orderId = Number(order.id);
  if (trackingTimersByOrder.has(orderId)) return;

  const cityCenter = await getCityCenter(getDispatcherCity());
  const pLat = Number(order.pickupLat) || cityCenter.lat;
  const pLng = Number(order.pickupLng) || cityCenter.lon;
  const { dLat, dLng } = await resolveDropoffCoords(order);

  let state = orderRunStates.get(orderId);
  if (!state) {
    const startLat = Number(driver.lat) || pLat;
    const startLng = Number(driver.lng) || pLng;
    const route = await fetchOptimalRoadRoute({ lat: startLat, lng: startLng }, { lat: pLat, lng: pLng });
    const traffic = await analyzeTrafficFactor({
      lat: pLat,
      lng: pLng,
      distanceKm: route.distanceKm,
      baseDurationMin: route.baseDurationMin,
    });
    const totalMin = Math.max(
      1,
      Number(
        (
          traffic.adjustedDurationMin != null
            ? traffic.adjustedDurationMin
            : route.baseDurationMin * traffic.multiplier
        ).toFixed(1)
      )
    );

    state = {
      orderId,
      driverId: driver.id,
      phase: 'to_pickup',
      stage: 'en_route_to_pickup',
      stageLabel: 'Водій їде на точку',
      pathCoords: route.coords,
      stepIndex: 0,
      realisticTotalMinutes: totalMin,
      elapsedSimMinutes: 0,
      remainingMinutes: totalMin,
      traffic,
      curLat: startLat,
      curLng: startLng,
      dLat,
      dLng,
      arrivedPickupAt: null,
    };
    orderRunStates.set(orderId, state);
  } else if (!state.dLat || !state.dLng) {
    state.dLat = dLat;
    state.dLng = dLng;
  }

  const tickIntervalMs = 2000;
  const demoSpeedMultiplier = 1;

  const timer = setInterval(async () => {
    const currentState = orderRunStates.get(orderId);
    if (!currentState) {
      clearInterval(timer);
      trackingTimersByOrder.delete(orderId);
      return;
    }

    const targetLat = currentState.dLat || dLat || cityCenter.lat;
    const targetLng = currentState.dLng || dLng || cityCenter.lon;

    const totalSteps = Math.max(currentState.pathCoords.length - 1, 1);
    const stepMinutes = (tickIntervalMs / 1000 / 60) * demoSpeedMultiplier;
    currentState.elapsedSimMinutes += stepMinutes;

    const progress = Math.min(1, currentState.elapsedSimMinutes / currentState.realisticTotalMinutes);
    const nextStep = Math.min(totalSteps, Math.round(progress * totalSteps));
    currentState.stepIndex = nextStep;

    const [curLat, curLng] = currentState.pathCoords[nextStep] || [
      currentState.curLat ?? pLat,
      currentState.curLng ?? pLng,
    ];
    currentState.curLat = curLat;
    currentState.curLng = curLng;

    const liveDriverPayload = {
      ...driver,
      lat: curLat,
      lng: curLng,
    };

    const remainingMinutes = Math.max(
      0,
      Number((currentState.realisticTotalMinutes - currentState.elapsedSimMinutes).toFixed(1))
    );
    currentState.remainingMinutes = remainingMinutes;

    try {
      await apiRequest(`/drivers/${driver.id}/location`, 'PATCH', {
        lat: curLat,
        lng: curLng,
        source: isDemoDriverId(driver.id) ? 'demo' : 'real',
      });
    } catch {
      // Продовжуємо рух локально
    }

    const isFocused = focusedOrderId === orderId;
    if (isFocused && window.taxiMap) {
      const remainingCoords = currentState.pathCoords.slice(nextStep);
      if (remainingCoords.length >= 2) {
        setDispatchPolylineCoords(window.taxiMap, remainingCoords);
      }
    }

    if (
      currentState.phase === 'to_pickup' &&
      remainingMinutes <= 3 &&
      !notifiedPickupArrivalOrders.has(orderId)
    ) {
      notifiedPickupArrivalOrders.add(orderId);
      pushOrderChatMessage(
        orderId,
        'Система',
        `Водій ${driver.fullName} буде за ~${Math.max(1, Math.ceil(remainingMinutes))} хв (${currentState.traffic.label}).`
      );
      if (isFocused) {
        showAlert(
          'СПОВІЩЕННЯ ПАСАЖИРУ',
          `Водій ${driver.fullName} наближається до точки подачі (~${Math.max(1, Math.ceil(remainingMinutes))} хв).`
        );
      }
    }

    // Перевірка досягнення точки призначення за геолокацією (у фазі "to_dropoff")
    if (currentState.phase === 'to_dropoff') {
      const distToDropoffM = calcDistanceMeters(curLat, curLng, targetLat, targetLng);
      if (distToDropoffM <= 80 || nextStep >= totalSteps) {
        await completeOrderAutomaticallyByGps(orderId);
        return;
      }
    }

    if (nextStep >= totalSteps && currentState.phase === 'to_pickup') {
      currentState.phase = 'to_dropoff';
      currentState.stage = 'passenger_on_board';
      currentState.stageLabel = 'Пасажир у авто';
      currentState.elapsedSimMinutes = 0;
      currentState.stepIndex = 0;
      currentState.arrivedPickupAt = Date.now();

      const nextRoute = await fetchOptimalRoadRoute(
        { lat: pLat, lng: pLng },
        { lat: targetLat, lng: targetLng }
      );
      const nextTraffic = await analyzeTrafficFactor({
        lat: targetLat,
        lng: targetLng,
        distanceKm: nextRoute.distanceKm,
        baseDurationMin: nextRoute.baseDurationMin,
      });

      currentState.pathCoords = nextRoute.coords;
      currentState.traffic = nextTraffic;
      currentState.realisticTotalMinutes = Math.max(
        1,
        Number(
          (
            nextTraffic.adjustedDurationMin != null
              ? nextTraffic.adjustedDurationMin
              : nextRoute.baseDurationMin * nextTraffic.multiplier
          ).toFixed(1)
        )
      );
      currentState.remainingMinutes = currentState.realisticTotalMinutes;

      pushOrderChatMessage(
        orderId,
        'Система',
        `Пасажир у авто. Поїздка до точки призначення (~${Math.ceil(currentState.realisticTotalMinutes)} хв).`
      );

      if (isFocused) {
        showAlert(
          'ПАСАЖИР У АВТО',
          `Водій забрав пасажира та прямує до точки призначення (~${Math.ceil(currentState.realisticTotalMinutes)} хв).`
        );
      }
    }

    const phaseLabel =
      currentState.phase === 'to_pickup'
        ? `Водій їде на точку: ~${Math.max(1, Math.ceil(remainingMinutes))} хв`
        : `Пасажир у авто: ~${Math.max(1, Math.ceil(remainingMinutes))} хв`;

    if (onTick) {
      await onTick(
        liveDriverPayload,
        {
          remainingMinutes,
          phase: currentState.phase,
          stage: currentState.stage,
          stageLabel: currentState.stageLabel,
          phaseLabel,
          traffic: currentState.traffic,
          isFocused,
        }
      );
    }
  }, tickIntervalMs);

  trackingTimersByOrder.set(orderId, timer);
}

export function stopDriverTracking(orderId = null) {
  if (orderId != null) {
    const t = trackingTimersByOrder.get(Number(orderId));
    if (t) {
      clearInterval(t);
      trackingTimersByOrder.delete(Number(orderId));
    }
    return;
  }
  trackingTimersByOrder.forEach((t) => clearInterval(t));
  trackingTimersByOrder.clear();
}

export function initDriverDispatch(onDataChanged) {
  onDataChangedCallback = onDataChanged;
  bindReopenMatchModalAfterAlert();

  document.getElementById('confirm-driver-btn')?.addEventListener('click', async () => {
    if (!pendingOrderData || !currentCandidateDriver) return;

    const orderId = pendingOrderData.order.id;
    const driverId = currentCandidateDriver.driver.id;

    try {
      await apiRequest(`/orders/${orderId}/confirm-driver`, 'PATCH', { driverId });
      const confirmedOrder = { ...pendingOrderData.order, status: 'active', driverId };
      const confirmedDriver = currentCandidateDriver.driver;

      closeAllModals();
      pendingOrderData = null;
      candidatePool = [];
      candidatePoolIndex = 0;
      currentCandidateDriver = null;
      rejectedDriverIds = [];

      setFocusedTrackingOrder(confirmedOrder.id);
      if (onDataChanged) await onDataChanged();

      if (window.taxiMap) {
        await showOrderAndDriverOnMap(window.taxiMap, confirmedOrder, confirmedDriver);
        if (isDemoDriverId(confirmedDriver.id)) {
          await startDemoOrderSimulation(
            confirmedOrder,
            confirmedDriver,
            async (updatedDriver, info) => {
              if (info?.isFocused && window.taxiMap) {
                updateLiveDriverMarker(
                  window.taxiMap,
                  updatedDriver,
                  `${info.phaseLabel}<br>${info.traffic.label}`
                );
              }
            },
            {
              onDriverAccepted: async (ord) => {
                if (typeof onDriverReplyCallback === 'function') {
                  onDriverReplyCallback(ord.id, 'accept', '+');
                }
              },
              onPassengerBoarded: async (ord) => {
                if (typeof onDriverReplyCallback === 'function') {
                  onDriverReplyCallback(ord.id, 'board', '+');
                }
              },
            }
          );
        }
      }

      showAlert(
        'ВОДІЯ ПІДТВЕРДЖЕНО',
        `Призначено ${confirmedDriver.fullName}. Деталі замовлення #${orderId} надіслано водію.`
      );
    } catch (err) {
      closeAllModals();
      showAlert('ПОМИЛКА ПРИЗНАЧЕННЯ', err.message);
    }
  });

  document.getElementById('reject-driver-btn')?.addEventListener('click', async () => {
    if (!pendingOrderData || !currentCandidateDriver) return;

    const orderId = pendingOrderData.order.id;
    const rejectedId = currentCandidateDriver.driver.id;

    if (rejectedId && !rejectedDriverIds.includes(rejectedId)) {
      rejectedDriverIds.push(rejectedId);
    }

    try {
      const nextRes = await apiRequest(`/orders/${orderId}/next-candidate`, 'POST', {
        rejectedDriverIds,
      });

      if (nextRes && nextRes.matchedDriver) {
        const existsInPool = candidatePool.some(
          (c) => Number(c.driver.id) === Number(nextRes.matchedDriver.id)
        );
        if (!existsInPool) {
          candidatePool = rankCandidates([...candidatePool, nextRes.matchedDriver]);
        }
        const nextIdx = candidatePool.findIndex(
          (c) => Number(c.driver.id) === Number(nextRes.matchedDriver.id)
        );
        candidatePoolIndex = nextIdx >= 0 ? nextIdx : candidatePoolIndex + 1;
        currentCandidateDriver = candidatePool[candidatePoolIndex] || nextRes.matchedDriver;
        renderMatchedDriverModal();
        return;
      }
    } catch {
      // Переходимо до повторного кола
    }

    if (candidatePool.length > 0) {
      candidatePoolIndex = (candidatePoolIndex + 1) % candidatePool.length;
      currentCandidateDriver = candidatePool[candidatePoolIndex];
      rejectedDriverIds = [];

      if (candidatePoolIndex === 0) {
        document.getElementById('driver-match-modal')?.classList.add('hidden');
        reopenMatchModalAfterAlert = true;
        bindReopenMatchModalAfterAlert();
        showAlert(
          'ПОВТОРНИЙ ПЕРЕГЛЯД КАНДИДАТІВ',
          'Усі доступні водії переглянуті. Починаємо показ знову від найбільш підходящого до найменш підходящого.'
        );
        return;
      }

      renderMatchedDriverModal();
      return;
    }

    closeAllModals();
    if (window.taxiMap) {
      clearOrderRouteFromMap(window.taxiMap);
    }
    pendingOrderData = null;
    candidatePool = [];
    candidatePoolIndex = 0;
    currentCandidateDriver = null;
    rejectedDriverIds = [];
    showAlert(
      'ПОМИЛКА ПОШУКУ',
      'На жаль, вільних автомобілів у вибраному радіусі не знайдено. Спробуйте розширити пошук або змінити тариф.'
    );
  });

  document.getElementById('send-order-chat-btn')?.addEventListener('click', async () => {
    const input = document.getElementById('order-chat-input');
    const text = input?.value.trim();
    if (!text || activeChatOrderId === null) return;

    const time = new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
    if (!chatMessagesByOrder[activeChatOrderId]) {
      chatMessagesByOrder[activeChatOrderId] = [];
    }
    chatMessagesByOrder[activeChatOrderId].push({
      sender: 'Диспетчер',
      text,
      time,
    });
    input.value = '';
    renderChatMessages();

    try {
      await apiRequest(`/orders/${activeChatOrderId}/messages`, 'POST', { text });
    } catch {
      // Локальне повідомлення збережено
    }
  });
}