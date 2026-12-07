const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');

// Реєстрація нового користувача
exports.register = async (req, res) => {
  try {
    const { fullName, email, password, role } = req.body;

    // Перевірка, чи існує користувач
    const existingUser = await User.findOne({ where: { email } });
    if (existingUser) {
      return res.status(400).json({ message: 'Користувач з таким email вже існує' });
    }

    // Хешування пароля (вимога ТЗ)
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Створення користувача в БД
    const newUser = await User.create({
      fullName,
      email,
      password: hashedPassword,
      role: role || 'dispatcher',
    });

    res.status(201).json({
      message: 'Користувача успішно зареєстровано',
      user: {
        id: newUser.id,
        fullName: newUser.fullName,
        email: newUser.email,
        role: newUser.role,
      },
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Помилка сервера при реєстрації' });
  }
};

// Вхід в систему (Логін)
exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Пошук користувача
    const user = await User.findOne({ where: { email } });
    if (!user) {
      return res.status(400).json({ message: 'Невірний логін або пароль' });
    }

    // Перевірка пароля
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Невірний логін або пароль' });
    }

    // Генерація JWT-токена
    const token = jwt.sign(
      { id: user.id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '12h' }
    );

    res.json({
      token,
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Помилка сервера при вході' });
  }
};