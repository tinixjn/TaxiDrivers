// Розрахунок відстані між двома точками на карті в кілометрах (формула гаверсинуса)
function calculateDistanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371; // Радіус Землі в км
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// Зважений алгоритм вибору найкращого водія
function findBestDriver(availableDrivers, pickupLat, pickupLng) {
  if (!availableDrivers || availableDrivers.length === 0) {
    return null;
  }

  // Вагові коефіцієнти (сума = 1.0)
  const WEIGHT_DISTANCE = 0.65; // Пріоритет близькості до пасажира (65%)
  const WEIGHT_RATING = 0.35;   // Пріоритет високого рейтингу водія (35%)

  let bestDriver = null;
  let highestScore = -Infinity;

  for (const driver of availableDrivers) {
    const distance = calculateDistanceKm(
      pickupLat,
      pickupLng,
      driver.lat,
      driver.lng
    );

    // Нормалізація показників до шкали [0..1]
    // Чим менша відстань, тим ближче оцінка до 1 (максимальний радіус пошуку 20 км)
    const distanceScore = Math.max(0, 1 - distance / 20);
    // Рейтинг від 1 до 5 переводимо у [0..1]
    const ratingScore = driver.rating / 5.0;

    // Підсумковий зважений бал
    const totalScore =
      distanceScore * WEIGHT_DISTANCE + ratingScore * WEIGHT_RATING;

    if (totalScore > highestScore) {
      highestScore = totalScore;
      bestDriver = {
        driver,
        distanceKm: Number(distance.toFixed(2)),
        matchScore: Number((totalScore * 100).toFixed(1)), // Відсоток відповідності
      };
    }
  }

  return bestDriver;
}

module.exports = { findBestDriver, calculateDistanceKm };