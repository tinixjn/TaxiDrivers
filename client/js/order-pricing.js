import {
  setPickupPoint,
  setDropoffPoint,
  clearOrderRouteFromMap,
  searchLocalAddresses,
} from './map-order-interactive.js';

const TARIFF_COEFFICIENTS_STORAGE_KEY = 'taxi_tariff_coefficients_v1';

const DEFAULT_TARIFF_COEFFICIENTS = {
  economy: { base: 40, perKm: 11, perOrder: 5 },
  standard: { base: 55, perKm: 15, perOrder: 8 },
  business: { base: 85, perKm: 22, perOrder: 12 },
};

export function getTariffCoefficients() {
  try {
    const raw = localStorage.getItem(TARIFF_COEFFICIENTS_STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_TARIFF_COEFFICIENTS);
    const parsed = JSON.parse(raw);
    return {
      economy: { ...DEFAULT_TARIFF_COEFFICIENTS.economy, ...(parsed?.economy || {}) },
      standard: { ...DEFAULT_TARIFF_COEFFICIENTS.standard, ...(parsed?.standard || {}) },
      business: { ...DEFAULT_TARIFF_COEFFICIENTS.business, ...(parsed?.business || {}) },
    };
  } catch {
    return structuredClone(DEFAULT_TARIFF_COEFFICIENTS);
  }
}

export function saveTariffCoefficients(nextCoefs) {
  const normalized = {
    economy: {
      base: Number(nextCoefs?.economy?.base ?? DEFAULT_TARIFF_COEFFICIENTS.economy.base),
      perKm: Number(nextCoefs?.economy?.perKm ?? DEFAULT_TARIFF_COEFFICIENTS.economy.perKm),
      perOrder: Number(nextCoefs?.economy?.perOrder ?? DEFAULT_TARIFF_COEFFICIENTS.economy.perOrder),
    },
    standard: {
      base: Number(nextCoefs?.standard?.base ?? DEFAULT_TARIFF_COEFFICIENTS.standard.base),
      perKm: Number(nextCoefs?.standard?.perKm ?? DEFAULT_TARIFF_COEFFICIENTS.standard.perKm),
      perOrder: Number(nextCoefs?.standard?.perOrder ?? DEFAULT_TARIFF_COEFFICIENTS.standard.perOrder),
    },
    business: {
      base: Number(nextCoefs?.business?.base ?? DEFAULT_TARIFF_COEFFICIENTS.business.base),
      perKm: Number(nextCoefs?.business?.perKm ?? DEFAULT_TARIFF_COEFFICIENTS.business.perKm),
      perOrder: Number(nextCoefs?.business?.perOrder ?? DEFAULT_TARIFF_COEFFICIENTS.business.perOrder),
    },
  };
  localStorage.setItem(TARIFF_COEFFICIENTS_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

let pickupCoords = null;
let dropoffCoords = null;
let pickupDebounceTimer = null;
let dropoffDebounceTimer = null;

export function getSelectedRouteCoords() {
  return {
    pickupCoords,
    dropoffCoords,
  };
}

function calcDistanceKm(c1, c2) {
  if (!c1 || !c2) return null;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(c2.lat - c1.lat);
  const dLon = toRad(c2.lon - c1.lon);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(c1.lat)) * Math.cos(toRad(c2.lat)) * Math.sin(dLon / 2) ** 2;
  return Number((2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 1.25).toFixed(1));
}

export function resetOrderRouteState() {
  pickupCoords = null;
  dropoffCoords = null;
  const distInput = document.getElementById('order-distance');
  if (distInput) distInput.value = '';
  document.getElementById('pickup-suggestions')?.classList.add('hidden');
  document.getElementById('dropoff-suggestions')?.classList.add('hidden');
  if (window.taxiMap) {
    clearOrderRouteFromMap(window.taxiMap);
  }
}

export function updateOrderPricePreview(orders = []) {
  const activeOrdersCount = orders.filter((o) => o.status === 'active').length;
  const tariff = document.querySelector('input[name="tariff"]:checked')?.value || 'standard';
  const distInput = document.getElementById('order-distance');
  const priceEl = document.getElementById('order-price-preview');
  const metaEl = document.getElementById('order-formula-meta');

  // Поки немає обох точок — не показуємо фіктивні 5 км і вартість
  if (!pickupCoords || !dropoffCoords) {
    if (distInput) distInput.value = '';
    if (priceEl) priceEl.textContent = '—';
    if (metaEl) {
      metaEl.textContent = `Вкажіть точки «Звідки» та «Куди» • Активних замовлень: ${activeOrdersCount} • Клас: ${tariff.toUpperCase()}`;
    }
    return;
  }

  const computedDist = calcDistanceKm(pickupCoords, dropoffCoords);
  const distanceKm = Math.max(computedDist || 1.0, 1.0);
  if (distInput) distInput.value = distanceKm;

  const coefficients = getTariffCoefficients();
  const coef = coefficients[tariff] || coefficients.standard;
  const total = Math.round(
    coef.base + distanceKm * coef.perKm + activeOrdersCount * coef.perOrder
  );

  if (priceEl) priceEl.textContent = `${total} ГРН`;
  if (metaEl) {
    metaEl.textContent = `Відстань: ${distanceKm} км • Активних замовлень: ${activeOrdersCount} • Клас: ${tariff.toUpperCase()}`;
  }
}

// Оновлення координат, адреси та ціни при перетягуванні точки мишкою на карті
export function applyDraggedRoutePoint(pointType, moved, orders = []) {
  if (!moved) return;
  const lat = Number(moved.lat);
  const lon = Number(moved.lon ?? moved.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

  if (pointType === 'pickup') {
    pickupCoords = { lat, lon };
    const inputEl = document.getElementById('order-pickup');
    if (inputEl && moved.address) {
      inputEl.value = moved.address;
    }
  } else if (pointType === 'dropoff') {
    dropoffCoords = { lat, lon };
    const inputEl = document.getElementById('order-dropoff');
    if (inputEl && moved.address) {
      inputEl.value = moved.address;
    }
  }

  updateOrderPricePreview(orders);
}

async function searchAddressSuggestions(query, dropdownEl, onSelect) {
  if (query.length < 2) {
    dropdownEl.classList.add('hidden');
    return;
  }

  try {
    const places = await searchLocalAddresses(query);

    if (!places.length) {
      dropdownEl.classList.add('hidden');
      return;
    }

    dropdownEl.innerHTML = places
      .map((p, idx) => `<div class="suggestion-item" data-idx="${idx}">${p.label}</div>`)
      .join('');

    dropdownEl.querySelectorAll('.suggestion-item').forEach((item, idx) => {
      item.addEventListener('click', () => {
        const chosen = places[idx];
        onSelect({
          label: chosen.label,
          lat: chosen.lat,
          lon: chosen.lon,
        });
        dropdownEl.classList.add('hidden');
      });
    });

    dropdownEl.classList.remove('hidden');
  } catch (err) {
    console.error('Помилка пошуку адреси:', err);
  }
}

export function initOrderPricing(getOrders) {
  const pickupInput = document.getElementById('order-pickup');
  const dropoffInput = document.getElementById('order-dropoff');
  const pickupDropdown = document.getElementById('pickup-suggestions');
  const dropoffDropdown = document.getElementById('dropoff-suggestions');

  pickupInput?.addEventListener('input', (e) => {
    pickupCoords = null;
    updateOrderPricePreview(getOrders());
    clearTimeout(pickupDebounceTimer);
    pickupDebounceTimer = setTimeout(() => {
      searchAddressSuggestions(e.target.value.trim(), pickupDropdown, (place) => {
        pickupInput.value = place.label;
        pickupCoords = { lat: place.lat, lon: place.lon };
        if (window.taxiMap) {
          setPickupPoint(window.taxiMap, place.lat, place.lon, place.label);
        }
        updateOrderPricePreview(getOrders());
      });
    }, 250);
  });

  dropoffInput?.addEventListener('input', (e) => {
    dropoffCoords = null;
    updateOrderPricePreview(getOrders());
    clearTimeout(dropoffDebounceTimer);
    dropoffDebounceTimer = setTimeout(() => {
      searchAddressSuggestions(e.target.value.trim(), dropoffDropdown, (place) => {
        dropoffInput.value = place.label;
        dropoffCoords = { lat: place.lat, lon: place.lon };
        if (window.taxiMap) {
          setDropoffPoint(window.taxiMap, place.lat, place.lon, place.label);
        }
        updateOrderPricePreview(getOrders());
      });
    }, 250);
  });

  document.querySelectorAll('input[name="tariff"]').forEach((radio) => {
    radio.addEventListener('change', () => updateOrderPricePreview(getOrders()));
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.address-autocomplete-wrapper')) {
      pickupDropdown?.classList.add('hidden');
      dropoffDropdown?.classList.add('hidden');
    }
  });
}