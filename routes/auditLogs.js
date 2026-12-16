const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const AuditLog = require('../models/AuditLog');
const { protectAdmin } = require('../middleware/auth');

// GET /api/audit-logs/entity/:entityType/:entityId — full correction timeline for one record
router.get('/entity/:entityType/:entityId', protectAdmin, async (req, res) => {
  try {
    const { entityType, entityId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(entityId)) {
      return res.status(400).json({ message: 'Invalid entity ID' });
    }
    const types = entityType === 'Billing'
      ? ['Invoice', 'Quotation', 'Receipt']
      : [entityType];

    const logs = await AuditLog.find({
      entityType: { $in: types },
      entityId,
    }).sort({ correctedAt: -1, createdAt: -1 });

    res.json(logs);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/audit-logs/summary?entityType=Client — correction counts & latest label map by entityId
router.get('/summary', protectAdmin, async (req, res) => {
  try {
    const { entityType } = req.query;
    const match = { action: 'EDIT' };
    if (entityType) {
      match.entityType = entityType === 'Billing'
        ? { $in: ['Invoice', 'Quotation', 'Receipt'] }
        : entityType;
    }

    const grouped = await AuditLog.aggregate([
      { $match: match },
      { $sort: { correctedAt: -1, createdAt: -1 } },
      {
        $group: {
          _id: '$entityId',
          count: { $sum: 1 },
          latestLabel: { $first: '$correctionLabel' },
          latestReason: { $first: '$reason' },
          latestAt: { $first: '$correctedAt' },
          entityType: { $first: '$entityType' },
        },
      },
    ]);

    const summary = {};
    for (const item of grouped) {
      summary[String(item._id)] = {
        count: item.count,
        latestLabel: item.latestLabel,
        latestReason: item.latestReason,
        latestAt: item.latestAt,
        entityType: item.entityType,
      };
    }
    res.json(summary);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/audit-logs — global correction & deletion log across all sections
router.get('/', protectAdmin, async (req, res) => {
  try {
    const { entityType, action, search } = req.query;
    const filter = {};
    if (entityType && entityType !== 'All') {
      filter.entityType = entityType;
    }
    if (action && action !== 'All') {
      filter.action = action;
    }
    if (search && search.trim()) {
      const rx = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { entityLabel: rx },
        { reason: rx },
        { correctionLabel: rx },
        { entityType: rx },
      ];
    }

    const logs = await AuditLog.find(filter)
      .sort({ correctedAt: -1, createdAt: -1 })
      .limit(500);

    res.json(logs);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
