const mongoose = require('mongoose');

const changeSchema = new mongoose.Schema({
  field:    { type: String, required: true },
  label:    { type: String, required: true },
  oldValue: { type: mongoose.Schema.Types.Mixed },
  newValue: { type: mongoose.Schema.Types.Mixed },
}, { _id: false });

const auditLogSchema = new mongoose.Schema({
  entityType: {
    type: String,
    required: true,
    enum: ['Client', 'Lead', 'Project', 'Invoice', 'Quotation', 'Receipt', 'Staff', 'Employee', 'Department', 'Shift', 'Attendance'],
    index: true,
  },
  entityId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    index: true,
  },
  entityLabel: {
    type: String,
    trim: true,
    default: '',
  },
  action: {
    type: String,
    required: true,
    enum: ['EDIT', 'DELETE'],
    index: true,
  },
  correctionNumber: {
    type: Number,
    default: 0,
  },
  correctionLabel: {
    type: String,
    required: true,
    trim: true,
  },
  reason: {
    type: String,
    required: true,
    trim: true,
  },
  changes: {
    type: [changeSchema],
    default: [],
  },
  previousSnapshot: {
    type: mongoose.Schema.Types.Mixed,
  },
  performedBy: {
    id:       { type: mongoose.Schema.Types.ObjectId },
    name:     { type: String, default: 'Admin' },
    username: { type: String, default: '' },
    role:     { type: String, default: 'admin' },
  },
  correctedAt: {
    type: Date,
    default: Date.now,
    index: true,
  },
}, { timestamps: true });

auditLogSchema.index({ entityType: 1, entityId: 1, correctedAt: -1 });

module.exports = mongoose.model('AuditLog', auditLogSchema);
