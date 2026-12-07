const express = require('express');
const router = express.Router();
const smsController = require('../controllers/smsController');

router.post('/incoming', smsController.handleIncomingSms);
router.post('/send-order', smsController.sendOrderSmsToDriver);

module.exports = router;