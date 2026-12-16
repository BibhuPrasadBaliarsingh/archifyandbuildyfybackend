const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const Admin = require('../models/Admin');
const Employee = require('../models/Employee');
const { protectAdmin } = require('../middleware/auth');

const signToken = (id, role) =>
  jwt.sign({ id, role }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRE || '7d' });

// POST /api/auth/login — unified login (auto-detects Admin or Employee)
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ message: 'Username and password required' });
    }

    const admin = await Admin.findOne({ username });
    if (admin && (await admin.matchPassword(password))) {
      return res.json({ token: signToken(admin._id, 'admin'), role: 'admin', name: admin.username });
    }

    const employee = await Employee.findOne({ username }).populate('shift');
    if (employee && (await employee.matchPassword(password))) {
      return res.json({
        token: signToken(employee._id, 'employee'),
        role: 'employee',
        name: `${employee.first_name} ${employee.last_name}`,
        id: employee._id,
        shift: employee.shift,
      });
    }

    return res.status(401).json({ message: 'Invalid username or password' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/auth/admin/login
router.post('/admin/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password)
      return res.status(400).json({ message: 'Username and password required' });

    const admin = await Admin.findOne({ username });
    if (!admin || !(await admin.matchPassword(password)))
      return res.status(401).json({ message: 'Invalid username or password' });

    res.json({ token: signToken(admin._id, 'admin'), role: 'admin', name: admin.username });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/auth/admin/verify-password — verify logged-in admin password before allowing edits
router.post('/admin/verify-password', protectAdmin, async (req, res) => {
  try {
    const { password } = req.body;
    if (!password) {
      return res.status(400).json({ message: 'Admin password is required' });
    }
    const admin = await Admin.findById(req.admin._id);
    if (!admin || !(await admin.matchPassword(password))) {
      return res.status(401).json({ message: 'Incorrect admin password' });
    }
    const editToken = jwt.sign(
      { id: admin._id, role: 'admin', purpose: 'edit_auth' },
      process.env.JWT_SECRET,
      { expiresIn: '30m' }
    );
    res.json({ verified: true, editToken });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/auth/employee/login
router.post('/employee/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password)
      return res.status(400).json({ message: 'Username and password required' });

    const employee = await Employee.findOne({ username }).populate('shift');
    if (!employee || !(await employee.matchPassword(password)))
      return res.status(401).json({ message: 'Incorrect login details' });

    res.json({
      token: signToken(employee._id, 'employee'),
      role: 'employee',
      name: `${employee.first_name} ${employee.last_name}`,
      id: employee._id,
      shift: employee.shift,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/auth/admin/seed (dev/bootstrap only — blocked once any admin exists or in production unless ALLOW_SEED=true)
router.post('/admin/seed', async (req, res) => {
  try {
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_SEED !== 'true') {
      return res.status(403).json({ message: 'Seed endpoint is disabled in production' });
    }
    const count = await Admin.countDocuments();
    if (count > 0) return res.status(403).json({ message: 'Admin already exists' });
    await Admin.create({ username: 'admin', password: 'admin123', name: 'Administrator' });
    res.json({ message: 'Admin created' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
