const jwt = require('jsonwebtoken');
const AuditLog = require('../models/AuditLog');

const MAX_EDITS_PER_RECORD = 2;

const WORD_ORDINALS = [
  '',
  'First',
  'Second',
  'Third',
  'Fourth',
  'Fifth',
  'Sixth',
  'Seventh',
  'Eighth',
  'Ninth',
  'Tenth',
];

const formatOrdinalNumber = (n) => {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
};

const formatCorrectionLabel = (count) => {
  const num = Number(count) || 1;
  if (num >= 1 && num <= 10) {
    return `${WORD_ORDINALS[num]} Correction`;
  }
  return `${formatOrdinalNumber(num)} Correction`;
};

const extractAuditReason = (req) => {
  const raw = req.body?.auditReason || req.headers?.['x-audit-reason'] || '';
  return String(raw).trim();
};

const requireAuditReason = (req, res) => {
  const reason = extractAuditReason(req);
  if (!reason) {
    res.status(400).json({ message: 'Reason / remark is required for this correction or deletion.' });
    return null;
  }
  if (req.body && typeof req.body === 'object') {
    delete req.body.auditReason;
  }
  return reason;
};

const requireEditAuthorization = async ({ req, res, entityType, entityId }) => {
  const editToken = req.headers?.['x-edit-token'] || req.body?.editToken || '';
  if (req.body && typeof req.body === 'object') {
    delete req.body.editToken;
  }
  if (!editToken) {
    res.status(403).json({
      message: 'Admin password verification is required before editing.',
      code: 'ADMIN_PASSWORD_REQUIRED',
    });
    return false;
  }

  try {
    const decoded = jwt.verify(editToken, process.env.JWT_SECRET);
    if (
      decoded.purpose !== 'edit_auth' ||
      decoded.role !== 'admin' ||
      (req.admin?._id && String(decoded.id) !== String(req.admin._id))
    ) {
      res.status(403).json({
        message: 'Invalid admin edit verification. Please re-enter admin password.',
        code: 'ADMIN_PASSWORD_REQUIRED',
      });
      return false;
    }
  } catch {
    res.status(403).json({
      message: 'Admin edit verification expired. Please re-enter admin password.',
      code: 'ADMIN_PASSWORD_REQUIRED',
    });
    return false;
  }

  const types = entityType === 'Billing' || ['Invoice', 'Quotation', 'Receipt'].includes(entityType)
    ? ['Invoice', 'Quotation', 'Receipt']
    : [entityType];

  const editCount = await AuditLog.countDocuments({
    entityType: { $in: types },
    entityId,
    action: 'EDIT',
  });

  if (editCount >= MAX_EDITS_PER_RECORD) {
    res.status(403).json({
      message: `Edit limit reached (maximum ${MAX_EDITS_PER_RECORD} edits allowed). Please create a new record instead.`,
      code: 'EDIT_LIMIT_REACHED',
      editCount,
      maxEdits: MAX_EDITS_PER_RECORD,
    });
    return false;
  }

  return true;
};

const sanitizeSnapshot = (doc) => {
  if (!doc || typeof doc !== 'object') return doc;
  const plain = typeof doc.toObject === 'function' ? doc.toObject({ virtuals: false }) : { ...doc };
  delete plain.password;
  delete plain.__v;
  return plain;
};

const SKIP_DIFF_FIELDS = new Set([
  '_id', 'id', '__v', 'createdAt', 'updatedAt', 'password', 'auditReason', 'editToken',
]);

// Alias pairs on schemas where keeping one canonical key prevents duplicate diff lines
const ALIAS_CANONICAL_SKIP = new Set([
  'invoiceNumber', 'clientName', 'clientAddress', 'clientContact', 'date', 'dueDate',
  'quotationDate', 'validDate', 'requestedBy', 'presentAddress', 'projectLocation',
  'projectType', 'contactNumber', 'preparedBy', 'planType', 'totalArea', 'tax', 'total',
  'unitPrice', 'paymentDate', 'paymentMode', 'transactionRef', 'linkedInvoiceId',
  'linkedInvoiceNumber', 'linkedInvoiceTotal', 'linkedInvoiceBalance',
]);

const FIELD_LABELS = {
  invoice_number: 'Document #',
  client_name: 'Client Name',
  client_address: 'Client Address',
  client_contact: 'Client Contact',
  invoice_date: 'Date',
  due_date: 'Due Date',
  quotation_date: 'Quotation Date',
  valid_date: 'Valid Upto',
  requested_by: 'Requested By',
  present_address: 'Present Address',
  project_location: 'Project Location',
  project_type: 'Project Type',
  contact_number: 'Contact Number',
  prepared_by: 'Prepared By',
  plan_type: 'Plan Type',
  total_area: 'Total Area (Sqft)',
  unit_price: 'Unit Price (₹)',
  subTotal: 'Sub Total',
  gst: 'GST (%)',
  grand_total: 'Grand Total',
  amountPaid: 'Amount Paid',
  payment_date: 'Payment Date',
  payment_mode: 'Mode of Payment',
  transaction_ref: 'Reference No.',
  lineItems: 'Line Items',
  fullname: 'Full Name',
  whatsapp_number: 'WhatsApp Number',
  lead_name: 'Lead Name',
  lead_status: 'Lead Status',
  project_budget: 'Budget',
  overallStatus: 'Overall Status',
  first_name: 'First Name',
  last_name: 'Last Name',
  work_report: 'Work Report',
};

const humanizeField = (key) => {
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  return key
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, c => c.toUpperCase());
};

const normalizeComparable = (val) => {
  if (val === undefined || val === null || val === '') return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && val._bsontype === 'ObjectId') return String(val);
  if (Array.isArray(val)) return JSON.stringify(val.map(normalizeComparable));
  if (typeof val === 'object') {
    if (val._id) return String(val._id);
    const sorted = {};
    for (const k of Object.keys(val).sort()) {
      sorted[k] = normalizeComparable(val[k]);
    }
    return JSON.stringify(sorted);
  }
  return String(val);
};

const formatDisplayValue = (val) => {
  if (val === undefined || val === null || val === '') return '—';
  if (val instanceof Date) return val.toISOString().split('T')[0];
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(val)) {
    return val.split('T')[0];
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return 'None';
    if (typeof val[0] === 'object') {
      return val.map(v => v.description ? `${v.description} (₹${v.amount ?? 0})` : JSON.stringify(v)).join('; ');
    }
    return val.join(', ');
  }
  if (typeof val === 'object') {
    if (val.name) return val.name;
    if (val.shift) return val.shift;
    if (val.status && Object.prototype.hasOwnProperty.call(val, 'architect')) {
      return `${val.status}${val.architect ? ` (${val.architect})` : ''}`;
    }
    return JSON.stringify(val);
  }
  return String(val);
};

const computeFieldDiff = (beforeDoc, afterDoc, entityType) => {
  const before = sanitizeSnapshot(beforeDoc) || {};
  const after = sanitizeSnapshot(afterDoc) || {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const isInvoiceDoc = ['Invoice', 'Quotation', 'Receipt'].includes(entityType);
  const changes = [];

  for (const key of keys) {
    if (SKIP_DIFF_FIELDS.has(key)) continue;
    if (isInvoiceDoc && ALIAS_CANONICAL_SKIP.has(key)) continue;

    const oldComp = normalizeComparable(before[key]);
    const newComp = normalizeComparable(after[key]);
    if (oldComp === newComp) continue;

    changes.push({
      field: key,
      label: humanizeField(key),
      oldValue: formatDisplayValue(before[key]),
      newValue: formatDisplayValue(after[key]),
    });
  }
  return changes;
};

const getEntityLabel = (entityType, doc) => {
  if (!doc) return entityType;
  switch (entityType) {
    case 'Invoice':
    case 'Quotation':
    case 'Receipt': {
      const num = doc.invoice_number || doc.invoiceNumber || '';
      const name = doc.client_name || doc.clientName || doc.requested_by || doc.requestedBy || '';
      return [num, name].filter(Boolean).join(' — ') || entityType;
    }
    case 'Client':
      return doc.fullname || 'Client';
    case 'Lead':
      return doc.lead_name || 'Lead';
    case 'Project':
      return doc.clientName || 'Project';
    case 'Staff':
      return doc.fullname || doc.username || 'Staff';
    case 'Employee':
      return [doc.first_name, doc.last_name].filter(Boolean).join(' ') || doc.username || 'Employee';
    case 'Department':
      return doc.name || 'Department';
    case 'Shift':
      return doc.shift || 'Shift';
    case 'Attendance': {
      const empName = doc.employee && typeof doc.employee === 'object'
        ? [doc.employee.first_name, doc.employee.last_name].filter(Boolean).join(' ')
        : '';
      return [empName || 'Employee', doc.date || ''].filter(Boolean).join(' — ');
    }
    default:
      return entityType;
  }
};

const recordAuditLog = async ({
  req,
  entityType,
  entityId,
  beforeDoc,
  afterDoc = null,
  action = 'EDIT',
  reason,
}) => {
  const editCount = await AuditLog.countDocuments({
    entityType,
    entityId,
    action: 'EDIT',
  });

  const correctionNumber = action === 'EDIT' ? editCount + 1 : editCount;
  const correctionLabel = action === 'EDIT'
    ? formatCorrectionLabel(correctionNumber)
    : (editCount > 0 ? `Deleted (after ${formatCorrectionLabel(editCount)})` : 'Deleted');

  const changes = action === 'EDIT'
    ? computeFieldDiff(beforeDoc, afterDoc, entityType)
    : [];

  const actor = req?.admin
    ? { id: req.admin._id, name: req.admin.name || 'Admin', username: req.admin.username || '', role: 'admin' }
    : (req?.employee
        ? { id: req.employee._id, name: `${req.employee.first_name || ''} ${req.employee.last_name || ''}`.trim() || 'Employee', username: req.employee.username || '', role: 'employee' }
        : { name: 'System', username: '', role: 'system' });

  return AuditLog.create({
    entityType,
    entityId,
    entityLabel: getEntityLabel(entityType, afterDoc || beforeDoc),
    action,
    correctionNumber,
    correctionLabel,
    reason: String(reason || '').trim() || 'Updated by Admin',
    changes,
    previousSnapshot: sanitizeSnapshot(beforeDoc),
    performedBy: actor,
    correctedAt: new Date(),
  });
};

module.exports = {
  MAX_EDITS_PER_RECORD,
  formatCorrectionLabel,
  extractAuditReason,
  requireAuditReason,
  requireEditAuthorization,
  computeFieldDiff,
  getEntityLabel,
  recordAuditLog,
};
