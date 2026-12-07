let pickupMarker = null;
let dropoffMarker = null;
let routeLine = null;
let candidateDriverMarker = null;
let dispatchLine = null;
let onRoutePointDraggedCallback = null;

const cityBoundsCache = new Map();

const FALLBACK_CITY_CENTERS = {
  'кривий ріг': { lat: 47.9105, lon: 33.3918 },
  'київ': { lat: 50.4501, lon: 30.5234 },
  'львів': { lat: 49.8397, lon: 24.0297 },
  'дніпро': { lat: 48.4647, lon: 35.0462 },
  'одеса': { lat: 46.4825, lon: 30.7233 },
  'харків': { lat: 49.9935, lon: 36.2304 },
};

export function getDispatcherCity(fallbackCity = 'Кривий Ріг') {
  try {
    const rawUser = localStorage.getItem('user');
    const user = rawUser ? JSON.parse(rawUser) : null;
    const city =
      user?.city ||
      user?.workCity ||
      user?.locationCity ||
      user?.addressCity ||
      document.getElementById('profile-city')?.textContent ||
      fallbackCity;
    return String(city || fallbackCity).trim();
  } catch {
    return fallbackCity;
  }
}

export function formatShortAddress(place) {
  const addr = place?.address || {};
  const street =
    addr.road ||
    addr.pedestrian ||
    addr.residential ||
    addr.footway ||
    addr.square ||
    addr.amenity ||
    '';
  const house = addr.house_number || '';
  const city =
    addr.city ||
    addr.town ||
    addr.village ||
    addr.municipality ||
    addr.suburb ||
    '';

  const streetPart = street && house ? `${street}, ${house}` : street;
  const built = [streetPart, city].filter(Boolean);
  if (built.length) return built.join(', ');

  return String(place?.display_name || '')
    .split(',')
    .slice(0, 3)
    .join(',')
    .trim();
}

export async function getCityCenter(cityName) {
  const cleanCity = String(cityName || getDispatcherCity('Кривий Ріг')).trim();
  const key = cleanCity.toLowerCase();
  if (cityBoundsCache.has(key)) {
    return cityBoundsCache.get(key);
  }

  for (const [knownKey, coords] of Object.entries(FALLBACK_CITY_CENTERS)) {
    if (key.includes(knownKey)) {
      const matched = { city: cleanCity, lat: coords.lat, lon: coords.lon };
      cityBoundsCache.set(key, matched);
      return matched;
    }
  }

  try {
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(cleanCity)}&limit=1`;
    const res = await fetch(url);
    const data = await res.json();
    const coords = data?.features?.[0]?.geometry?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) {
      const result = { city: cleanCity, lon: Number(coords[0]), lat: Number(coords[1]) };
      cityBoundsCache.set(key, result);
      return result;
    }
  } catch {
    // Використовуємо резервні координати
  }

  return { city: cleanCity, lat: 47.9105, lon: 33.3918 };
}

function formatPhotonAddress(feature) {
  const p = feature?.properties || {};
  const street = p.street || p.name || '';
  const house = p.housenumber || '';
  const city = p.city || p.town || p.village || p.county || '';

  const streetPart = street && house ? `${street}, ${house}` : street;
  const built = [streetPart, city].filter(Boolean);
  return built.join(', ').trim();
}

export async function searchLocalAddresses(rawQuery) {
  const query = String(rawQuery || '').trim();
  if (query.length < 2) return [];

  const center = await getCityCenter(getDispatcherCity('Кривий Ріг'));
  const searchQuery = query.toLowerCase().includes(center.city.toLowerCase())
    ? query
    : `${center.city}, ${query}`;

  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(searchQuery)}&lat=${
    center.lat
  }&lon=${center.lon}&limit=10`;

  const res = await fetch(url);
  if (!res.ok) return [];
  const data = await res.json();
  const features = Array.isArray(data?.features) ? data.features : [];

  const seen = new Set();
  const results = [];

  for (const f of features) {
    const p = f?.properties || {};
    if (p.countrycode && String(p.countrycode).toUpperCase() !== 'UA') continue;

    const coords = f?.geometry?.coordinates || [];
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const distDeg = Math.hypot(lat - center.lat, lon - center.lon);
    if (distDeg > 0.65) continue;

    const label = formatPhotonAddress(f);
    if (!label) continue;

    const dedupKey = `${lat.toFixed(5)}_${lon.toFixed(5)}_${label}`;
    if (!seen.has(dedupKey)) {
      seen.add(dedupKey);
      results.push({ label, lat, lon });
    }
  }

  return results.slice(0, 6);
}

export async function reverseGeocodeLatLng(lat, lng) {
  try {
    const photonUrl = `https://photon.komoot.io/reverse?lat=${encodeURIComponent(
      lat
    )}&lon=${encodeURIComponent(lng)}`;
    const res = await fetch(photonUrl);
    if (res.ok) {
      const data = await res.json();
      const feature = data?.features?.[0];
      const formatted = formatPhotonAddress(feature);
      if (formatted) return formatted;
    }
  } catch {
    // Переходимо до резервного варіанту
  }

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&zoom=18&lat=${encodeURIComponent(
      lat
    )}&lon=${encodeURIComponent(lng)}`;
    const res = await fetch(url, {
      headers: { 'Accept-Language': 'uk', Accept: 'application/json' },
    });
    if (res.ok) {
      const data = await res.json();
      const formatted = formatShortAddress(data);
      if (formatted) return formatted;
    }
  } catch {
    // Ігноруємо мережеву помилку
  }

  const city = getDispatcherCity('Кривий Ріг');
  return `${city}, ${Number(lat).toFixed(4)}, ${Number(lng).toFixed(4)}`;
}

export function setRoutePointDragHandler(handler) {
  onRoutePointDraggedCallback = typeof handler === 'function' ? handler : null;
}

function attachDragBehavior(mapInstance, marker, pointType) {
  if (!marker || !marker.dragging) return;
  marker.dragging.enable();
  marker.off('dragend');
  marker.on('dragend', async () => {
    const { lat, lng } = marker.getLatLng();
    const address = await reverseGeocodeLatLng(lat, lng);
    const prefix = pointType === 'pickup' ? 'Звідки' : 'Куди';

    marker.unbindTooltip();
    marker.bindTooltip(`<b>${prefix}:</b> ${address}`, { direction: 'top' }).openTooltip();

    const targetMap = mapInstance || window.taxiMap;
    if (targetMap && typeof L !== 'undefined') {
      await updateRouteAndBounds(targetMap, { preserveView: true });
    }

    onRoutePointDraggedCallback?.(pointType, {
      lat: Number(lat),
      lon: Number(lng),
      address,
    });
  });
}

function createPinIcon(color) {
  const svg = encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="36" viewBox="0 0 26 36">
      <path fill="${color}" stroke="#ffffff" stroke-width="2" d="M13 1C6.9 1 2 5.9 2 12c0 8.5 11 22 11 22s11-13.5 11-22C24 5.9 19.1 1 13 1z"/>
      <circle cx="13" cy="12" r="4.5" fill="#ffffff"/>
    </svg>`
  );
  return L.icon({
    iconUrl: `data:image/svg+xml;utf8,${svg}`,
    iconSize: [26, 36],
    iconAnchor: [13, 34],
  });
}

function createCarMarkerIcon() {
  return L.icon({
    iconUrl: './assets/icons/car-marker.png',
    iconSize: [36, 24],
    iconAnchor: [18, 12],
    tooltipAnchor: [0, -12],
  });
}

export async function fetchOptimalRoadRoute(startLatLng, endLatLng) {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${startLatLng.lng},${startLatLng.lat};${endLatLng.lng},${endLatLng.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url);
    const data = await res.json();

    if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
      const route = data.routes[0];
      const coords = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
      const distanceKm = Number((route.distance / 1000).toFixed(1));
      const baseDurationMin = Math.max(1, Number((route.duration / 60).toFixed(1)));
      return { coords, distanceKm, baseDurationMin };
    }
  } catch (err) {
    console.warn('Не вдалося отримати маршрут OSRM, використано пряму лінію:', err);
  }

  const fallbackCoords = [
    [startLatLng.lat, startLatLng.lng],
    [endLatLng.lat, endLatLng.lng],
  ];
  return {
    coords: fallbackCoords,
    distanceKm: 3.0,
    baseDurationMin: 6.0,
  };
}

export function hasHouseOrSpecificPoint(addressText, hasExplicitPoint = false) {
  if (hasExplicitPoint) return true;
  const trimmed = (addressText || '').trim();
  if (!trimmed) return false;

  const hasNumber = /\d+/.test(trimmed);
  const hasLandmark = /(вокзал|аеропорт|площа|майдан|парк|ринок|тц|трц|корп\.?|буд\.?)/i.test(trimmed);
  return hasNumber || hasLandmark;
}

export async function setPickupPoint(map, lat, lng, label = 'Точка подачі') {
  if (!map || typeof L === 'undefined') return;

  if (pickupMarker) map.removeLayer(pickupMarker);
  pickupMarker = L.marker([lat, lng], {
    icon: createPinIcon('#16a34a'),
    draggable: true,
  })
    .addTo(map)
    .bindTooltip(`<b>Звідки:</b> ${label}`, { direction: 'top' });

  attachDragBehavior(map, pickupMarker, 'pickup');
  await updateRouteAndBounds(map);
}

export async function setDropoffPoint(map, lat, lng, label = 'Точка призначення') {
  if (!map || typeof L === 'undefined') return;

  if (dropoffMarker) map.removeLayer(dropoffMarker);
  dropoffMarker = L.marker([lat, lng], {
    icon: createPinIcon('#dc2626'),
    draggable: true,
  })
    .addTo(map)
    .bindTooltip(`<b>Куди:</b> ${label}`, { direction: 'top' });

  attachDragBehavior(map, dropoffMarker, 'dropoff');
  await updateRouteAndBounds(map);
}

export async function showCandidateOnMap(map, driverObj, tooltipExtra = '') {
  if (!map || typeof L === 'undefined' || !driverObj) return;

  if (candidateDriverMarker) map.removeLayer(candidateDriverMarker);
  if (dispatchLine) map.removeLayer(dispatchLine);

  const center = await getCityCenter(getDispatcherCity());
  const dLat = Number(driverObj.lat) || center.lat;
  const dLng = Number(driverObj.lng) || center.lon;

  const tooltipHtml = `
    <div><b>${driverObj.fullName}</b></div>
    <div>${driverObj.carModel} (${driverObj.carNumber})</div>
    <div>Рейтинг: ${driverObj.rating ?? '5.0'}</div>
    ${tooltipExtra ? `<div>${tooltipExtra}</div>` : ''}
  `;

  candidateDriverMarker = L.marker([dLat, dLng], {
    icon: createCarMarkerIcon('#4f2582'),
    zIndexOffset: 1000,
  })
    .addTo(map)
    .bindTooltip(tooltipHtml, { direction: 'top' });

  if (pickupMarker) {
    const pLatLng = pickupMarker.getLatLng();
    const approachRoute = await fetchOptimalRoadRoute({ lat: dLat, lng: dLng }, pLatLng);
    dispatchLine = L.polyline(approachRoute.coords, {
      color: '#4f2582',
      weight: 4,
      dashArray: '8, 8',
      opacity: 0.9,
    }).addTo(map);
  }

  fitAllRouteLayers(map);
}

export function clearCandidateFromMap(map) {
  if (!map) return;
  if (candidateDriverMarker) {
    map.removeLayer(candidateDriverMarker);
    candidateDriverMarker = null;
  }
  if (dispatchLine) {
    map.removeLayer(dispatchLine);
    dispatchLine = null;
  }
}

export function clearOrderRouteFromMap(map) {
  if (!map) return;
  [pickupMarker, dropoffMarker, routeLine, candidateDriverMarker, dispatchLine].forEach((layer) => {
    if (layer) map.removeLayer(layer);
  });
  pickupMarker = null;
  dropoffMarker = null;
  routeLine = null;
  candidateDriverMarker = null;
  dispatchLine = null;
}

async function updateRouteAndBounds(map, { preserveView = false } = {}) {
  if (routeLine) {
    map.removeLayer(routeLine);
    routeLine = null;
  }

  if (pickupMarker && dropoffMarker) {
    const a = pickupMarker.getLatLng();
    const b = dropoffMarker.getLatLng();
    const roadRoute = await fetchOptimalRoadRoute(a, b);

    routeLine = L.polyline(roadRoute.coords, {
      color: '#6d00c1',
      weight: 5,
      opacity: 0.9,
    }).addTo(map);
  }

  if (!preserveView) {
    fitAllRouteLayers(map);
  }
}

function fitAllRouteLayers(map) {
  const layers = [pickupMarker, dropoffMarker, routeLine, candidateDriverMarker, dispatchLine].filter(Boolean);
  if (!layers.length) return;

  if (layers.length === 1 && pickupMarker) {
    const ll = pickupMarker.getLatLng();
    map.setView([ll.lat, ll.lng], 16);
    return;
  }

  const group = L.featureGroup(layers);
  map.fitBounds(group.getBounds(), {
    paddingTopLeft: [50, 50],
    paddingBottomRight: [460, 50],
  });
}

export async function showOrderAndDriverOnMap(map, order, driver) {
  if (!map || typeof L === 'undefined' || !order) return;

  clearOrderRouteFromMap(map);

  const center = await getCityCenter(getDispatcherCity());
  const pLat = Number(order.pickupLat) || center.lat;
  const pLng = Number(order.pickupLng) || center.lon;
  await setPickupPoint(map, pLat, pLng, order.pickupAddress);

  let dLat = Number(order.dropoffLat);
  let dLng = Number(order.dropoffLng);

  if ((!dLat || !dLng) && order.dropoffAddress) {
    const found = await searchLocalAddresses(order.dropoffAddress);
    if (found.length > 0) {
      dLat = found[0].lat;
      dLng = found[0].lon;
    }
  }

  if (dLat && dLng) {
    await setDropoffPoint(map, dLat, dLng, order.dropoffAddress);
  }

  if (driver && driver.lat && driver.lng) {
    await showCandidateOnMap(map, driver);
  }
}

export function updateLiveDriverMarker(map, driver, tooltipExtra = '') {
  if (!map || typeof L === 'undefined' || !driver) return;
  const lat = Number(driver.lat);
  const lng = Number(driver.lng);
  if (!lat || !lng) return;

  if (!candidateDriverMarker) {
    candidateDriverMarker = L.marker([lat, lng], {
      icon: createCarMarkerIcon('#4f2582'),
      zIndexOffset: 1000,
    }).addTo(map);
  } else {
    candidateDriverMarker.setLatLng([lat, lng]);
  }

  const tooltipHtml = `
    <div><b>${driver.fullName}</b></div>
    <div>${driver.carModel} (${driver.carNumber})</div>
    <div>Рейтинг: ${driver.rating ?? '5.0'}</div>
    ${tooltipExtra ? `<div>${tooltipExtra}</div>` : ''}
  `;
  candidateDriverMarker.bindTooltip(tooltipHtml, { direction: 'top' });
}

export function setDispatchPolylineCoords(map, coords) {
  if (!map || typeof L === 'undefined' || !Array.isArray(coords) || coords.length < 2) return;
  if (dispatchLine) {
    dispatchLine.setLatLngs(coords);
  } else {
    dispatchLine = L.polyline(coords, {
      color: '#4f2582',
      weight: 4,
      dashArray: '8, 8',
      opacity: 0.9,
    }).addTo(map);
  }
}