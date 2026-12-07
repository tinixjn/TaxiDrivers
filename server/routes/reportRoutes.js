const express = require('express');
const router = express.Router();
const reportController = require('../controllers/reportController');

router.get('/xlsx', reportController.exportExcelReport);
router.get('/pdf', reportController.exportPdfReport);

module.exports = router;