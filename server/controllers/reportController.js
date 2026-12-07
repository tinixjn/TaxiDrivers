const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const { Op } = require('sequelize');
const Order = require('../models/Order');
const Driver = require('../models/Driver');

// Допоміжна функція для вибірки замовлень за період
async function getOrdersByPeriod(startDate, endDate) {
  const whereClause = {};
  if (startDate && endDate) {
    whereClause.createdAt = {
      [Op.between]: [new Date(startDate), new Date(endDate + 'T23:59:59')],
    };
  }
  return await Order.findAll({
    where: whereClause,
    include: [{ model: Driver, attributes: ['fullName', 'carNumber'] }],
    order: [['createdAt', 'DESC']],
  });
}

// Експорт звіту у формат XLSX (Excel)
exports.exportExcelReport = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const orders = await getOrdersByPeriod(startDate, endDate);

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Звіт по замовленнях');

    sheet.columns = [
      { header: 'ID', key: 'id', width: 10 },
      { header: 'Звідки', key: 'pickup', width: 25 },
      { header: 'Куди', key: 'dropoff', width: 25 },
      { header: 'Тариф', key: 'tariff', width: 15 },
      { header: 'Відстань (км)', key: 'distance', width: 15 },
      { header: 'Вартість (грн)', key: 'price', width: 15 },
      { header: 'Статус', key: 'status', width: 15 },
      { header: 'Водій', key: 'driver', width: 25 },
    ];

    let totalRevenue = 0;
    orders.forEach((order) => {
      totalRevenue += parseFloat(order.price);
      sheet.addRow({
        id: order.id,
        pickup: order.pickupAddress,
        dropoff: order.dropoffAddress,
        tariff: order.tariff,
        distance: order.distanceKm,
        price: parseFloat(order.price),
        status: order.status,
        driver: order.Driver ? `${order.Driver.fullName} (${order.Driver.carNumber})` : 'Не призначено',
      });
    });

    sheet.addRow({});
    sheet.addRow({ pickup: 'ЗАГАЛЬНА СУМА:', price: totalRevenue.toFixed(2) });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename=taxi_report.xlsx');

    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Помилка генерації XLSX-звіту' });
  }
};

// Експорт звіту у формат PDF
exports.exportPdfReport = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const orders = await getOrdersByPeriod(startDate, endDate);

    const doc = new PDFDocument({ margin: 40 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename=taxi_report.pdf');
    doc.pipe(res);

    doc.fontSize(18).text('TaxiService Support System - Financial Report', { align: 'center' });
    doc.moveDown();
    doc.fontSize(12).text(`Total orders count: ${orders.length}`);
    doc.moveDown();

    let total = 0;
    orders.forEach((order, index) => {
      total += parseFloat(order.price);
      doc
        .fontSize(10)
        .text(
          `${index + 1}. Order #${order.id} | Tariff: ${order.tariff} | Distance: ${order.distanceKm} km | Price: ${order.price} UAH | Status: ${order.status}`
        );
    });

    doc.moveDown();
    doc.fontSize(14).text(`Total Revenue: ${total.toFixed(2)} UAH`, { bold: true });
    doc.end();
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Помилка генерації PDF-звіту' });
  }
};