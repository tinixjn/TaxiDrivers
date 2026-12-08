const express = require('express');
const router = express.Router();
const dispatchController = require('../controllers/dispatchController');

// Маршрути для автопарку
router.get('/drivers', dispatchController.getAllDrivers);
router.post('/drivers', dispatchController.addDriver);
router.patch('/drivers/:id/location', dispatchController.updateDriverLocation);
router.post('/drivers/:id/location', dispatchController.updateDriverLocation);
router.patch('/drivers/:id', dispatchController.updateDriver);



// Маршрути для замовлень
router.get('/orders', dispatchController.getAllOrders);
router.post('/orders', dispatchController.createOrder);
router.patch('/orders/:id/confirm-driver', dispatchController.confirmDriver);
router.post('/orders/:id/next-candidate', dispatchController.nextCandidate);
router.patch('/orders/:id/complete', dispatchController.completeOrder);
router.patch('/orders/:id/cancel', dispatchController.cancelOrder);

router.get('/traffic', dispatchController.getTrafficStatus);

module.exports = router;