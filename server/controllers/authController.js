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

// Оновлення профілю користувача (зокрема міста диспетчера)
exports.updateProfile = async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

    if (!token) {
      return res.status(401).json({ message: 'Відсутній токен авторизації' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findByPk(decoded.id);

    if (!user) {
      return res.status(404).json({ message: 'Користувача не знайдено' });
    }

    if (typeof req.body.city === 'string') {
      user.city = req.body.city.trim();
    }

    await user.save();

    res.json({
      message: 'Профіль оновлено',
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        city: user.city,
      },
    });
  } catch (error) {
    console.error(error);
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      return res.status(401).json({ message: 'Недійсний або прострочений токен' });
    }
    res.status(500).json({ message: 'Помилка сервера при оновленні профілю' });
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