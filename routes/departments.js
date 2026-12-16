const express = require('express');
const router = express.Router();
const Department = require('../models/Department');
const Shift = require('../models/Shift');
const { protectAdmin } = require('../middleware/auth');
const { requireAuditReason, requireEditAuthorization, recordAuditLog } = require('../utils/auditLogger');

const STANDARD_DEPARTMENTS = [
  '2D PLAN',
  '3D ELEVATION',
  '3D ELEVATION DETAILING',
  'INTERIOR DESIGN',
  'STRUCTURE DETAILING',
  'LANDSCAPE DESIGNING',
  'BUILDING PLAN APPROVAL',
  'CONSTRUCTION DRAWING',
  'CONSTRUCTION & EXECUTION',
  'HOUSE PLAN AS PER VAASTU',
  'MODULAR KITCHEN',
  'RENOVATION',
  'SITE SUPERVISION',
  'HOUSE LOAN & FINANCE',
  'ACCOUNTS & BILLING',
  'SALES & MARKETING',
  'HUMAN RESOURCES (HR)',
  'ADMINISTRATION',
];

// Departments
router.get('/', protectAdmin, async (req, res) => {
  try {
    // Ensure all standard departments exist in database
    for (const name of STANDARD_DEPARTMENTS) {
      await Department.updateOne(
        { name: name.toUpperCase() },
        { $setOnInsert: { name: name.toUpperCase() } },
        { upsert: true }
      );
    }
    const departments = await Department.find().sort({ name: 1 });
    res.json(departments);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/', protectAdmin, async (req, res) => {
  try { res.status(201).json(await Department.create(req.body)); }
  catch (err) { res.status(400).json({ message: err.message }); }
});

router.put('/:id', protectAdmin, async (req, res) => {
  try {
    const allowed = await requireEditAuthorization({ req, res, entityType: 'Department', entityId: req.params.id });
    if (!allowed) return;

    const reason = requireAuditReason(req, res);
    if (!reason) return;

    const beforeDoc = await Department.findById(req.params.id).lean();
    if (!beforeDoc) return res.status(404).json({ message: 'Department not found' });

    const dept = await Department.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!dept) return res.status(404).json({ message: 'Department not found' });

    await recordAuditLog({
      req,
      entityType: 'Department',
      entityId: dept._id,
      beforeDoc,
      afterDoc: dept.toObject(),
      action: 'EDIT',
      reason,
    });

    res.json(dept);
  } catch (err) { res.status(400).json({ message: err.message }); }
});

router.delete('/:id', protectAdmin, async (req, res) => {
  try {
    const reason = requireAuditReason(req, res);
    if (!reason) return;

    const dept = await Department.findByIdAndDelete(req.params.id);
    if (!dept) return res.status(404).json({ message: 'Department not found' });

    await recordAuditLog({
      req,
      entityType: 'Department',
      entityId: dept._id,
      beforeDoc: dept.toObject(),
      action: 'DELETE',
      reason,
    });

    res.json({ message: 'Department deleted' });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// Shifts (nested under departments router for convenience)
router.get('/shifts/all', protectAdmin, async (req, res) => {
  try { res.json(await Shift.find().sort({ shift: 1 })); }
  catch (err) { res.status(500).json({ message: err.message }); }
});

router.post('/shifts', protectAdmin, async (req, res) => {
  try { res.status(201).json(await Shift.create(req.body)); }
  catch (err) { res.status(400).json({ message: err.message }); }
});

router.delete('/shifts/:id', protectAdmin, async (req, res) => {
  try {
    const reason = requireAuditReason(req, res);
    if (!reason) return;

    const shift = await Shift.findByIdAndDelete(req.params.id);
    if (!shift) return res.status(404).json({ message: 'Shift not found' });

    await recordAuditLog({
      req,
      entityType: 'Shift',
      entityId: shift._id,
      beforeDoc: shift.toObject(),
      action: 'DELETE',
      reason,
    });

    res.json({ message: 'Shift deleted' });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

module.exports = router;
