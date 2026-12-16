const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Invoice = require('../models/Invoice');
const { protectAdmin } = require('../middleware/auth');
const { sendExcel, formatDate } = require('../utils/export');
const { requireAuditReason, requireEditAuthorization, recordAuditLog } = require('../utils/auditLogger');
const { generateNextDocumentNumber } = require('../utils/documentNumber');

// Auto-generate invoice, quotation, or receipt number safely without delete collisions
const generateInvoiceNumber = (type) => generateNextDocumentNumber(Invoice, type);

const computeDocumentTotals = (data) => {
  const lineItems = Array.isArray(data.lineItems) ? data.lineItems : [];
  const discountRate = Number(data.discount || 0);
  const gstRate = Number(data.tax || data.gst || 0);
  const amountPaid = Math.max(0, Number(data.amountPaid || 0));

  const extraFloorsList = (Array.isArray(data.extraFloors) && data.extraFloors.length > 0)
    ? data.extraFloors
    : (Array.isArray(data.extra_floors) ? data.extra_floors : []);
  const extraFloorSum = extraFloorsList.length > 0
    ? extraFloorsList.reduce((s, f) => s + (Number(f.area) || 0), 0)
    : (Number(data.fourth) || 0) + (Number(data.fifth) || 0);
  const floorSum = (Number(data.ground) || 0)
    + (Number(data.first) || 0)
    + (Number(data.second) || 0)
    + (Number(data.third) || 0)
    + extraFloorSum;
  const quantity = Number(data.totalArea || data.total_area || 0) || Number(data.area || 0) || floorSum;
  const unitPrice = Number(data.unit_price || data.unitPrice || 0);
  const top2DBase = (quantity > 0 && unitPrice > 0) ? Math.round(quantity * unitPrice) : 0;
  const linesSum = lineItems.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);

  const baseAmount = top2DBase + linesSum;

  if (baseAmount > 0) {
    const discountAmount = discountRate > 0 ? (baseAmount * discountRate / 100) : 0;
    const afterDiscount = Math.max(0, baseAmount - discountAmount);
    const gstAmount = gstRate > 0 ? (afterDiscount * gstRate / 100) : 0;
    const total = Math.round((afterDiscount + gstAmount) * 100) / 100;
    const balance = Math.max(0, Math.round((total - amountPaid) * 100) / 100);
    return { subTotal: Math.round(afterDiscount * 100) / 100, total, balance };
  }

  const fallbackTotal = Number(data.total || data.grand_total || 0);
  if (fallbackTotal > 0) {
    const balance = Math.max(0, Math.round((fallbackTotal - amountPaid) * 100) / 100);
    return { subTotal: Number(data.subTotal || fallbackTotal), total: fallbackTotal, balance };
  }

  return { subTotal: 0, total: 0, balance: 0 };
};

const normalizeInvoiceDoc = (doc) => {
  const total = Number(doc.total ?? doc.grand_total ?? 0);
  const amountPaid = Math.max(0, Number(doc.amountPaid ?? doc.amount_paid ?? 0));
  const status = doc.status === 'Paid' || (total > 0 && amountPaid >= total)
    ? 'Paid'
    : amountPaid > 0
      ? 'Partial'
      : (doc.status || 'Unpaid');
  const balance = status === 'Paid'
    ? 0
    : Math.max(0, Math.round((total - amountPaid) * 100) / 100);

  const normalized = {
    ...doc,
    invoiceNumber: doc.invoiceNumber || doc.invoice_number || '',
    type: doc.type || 'Invoice',
    status,
    clientName: doc.clientName || doc.client_name || doc.requestedBy || doc.requested_by || '',
    clientContact: doc.clientContact || doc.client_contact || doc.contactNumber || doc.contact_number || '',
    siteLocation: doc.siteLocation || doc.site_location || doc.projectLocation || doc.project_location || '',
    date: doc.date || doc.invoice_date || doc.quotationDate || doc.quotation_date || doc.receipt_date || null,
    dueDate: doc.dueDate || doc.due_date || null,
    paymentDate: doc.paymentDate || doc.payment_date || null,
    paymentMode: doc.paymentMode || doc.payment_mode || '',
    transactionRef: doc.transactionRef || doc.transaction_ref || '',
    linkedInvoiceId: doc.linkedInvoiceId || doc.linked_invoice_id || null,
    linkedInvoiceNumber: doc.linkedInvoiceNumber || doc.linked_invoice_number || '',
    linkedInvoiceTotal: doc.linkedInvoiceTotal ?? doc.linked_invoice_total ?? null,
    linkedInvoiceBalance: doc.linkedInvoiceBalance ?? doc.linked_invoice_balance ?? null,
    total,
    amountPaid,
    balance,
    unitPrice: doc.unitPrice != null ? doc.unitPrice : (doc.unit_price != null ? doc.unit_price : ''),
    totalArea: doc.totalArea != null ? doc.totalArea : (doc.total_area != null ? doc.total_area : (doc.area || 0)),
    ground: doc.ground || 0,
    first: doc.first || 0,
    second: doc.second || 0,
    third: doc.third || 0,
    fourth: doc.fourth || 0,
    fifth: doc.fifth || 0,
    extraFloors: Array.isArray(doc.extraFloors) ? doc.extraFloors : (Array.isArray(doc.extra_floors) ? doc.extra_floors : []),
  };
  return normalized;
};

router.get('/', protectAdmin, async (req, res) => {
  try {
    const { type } = req.query;
    const filter = type && type !== 'All' ? { type } : {};
    const invoices = await Invoice.find(filter).sort({ createdAt: -1 });
    const normalized = invoices.map(inv => normalizeInvoiceDoc(inv.toObject({ virtuals: true })));
    res.json(normalized);
  } catch (err) { res.status(500).json({ message: err.message }); }
});

router.get('/export', protectAdmin, async (req, res) => {
  try {
    const invoices = await Invoice.find({ type: { $in: ['Quotation', 'Receipt'] } }).sort({ createdAt: -1 });
    const normalized = invoices.map(inv => normalizeInvoiceDoc(inv.toObject({ virtuals: true })));
    const headers = ['Doc #', 'Type', 'Client', 'Contact', 'Date', 'Valid / Payment Date', 'Status', 'Total', 'Paid', 'Balance', 'Notes'];
    const rows = normalized.map(invoice => [
      invoice.invoiceNumber,
      invoice.type,
      invoice.clientName,
      invoice.clientContact,
      formatDate(invoice.date),
      formatDate(invoice.dueDate),
      invoice.status,
      invoice.total,
      invoice.amountPaid,
      invoice.balance,
      invoice.notes,
    ]);
    sendExcel(res, 'quotations-receipts.xls', headers, rows);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/next-number', protectAdmin, async (req, res) => {
  try {
    const type = req.query.type || 'Quotation';
    const invoiceNumber = await generateInvoiceNumber(type);
    res.json({ invoiceNumber });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/:id', protectAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: 'Invalid invoice ID' });
    }

    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ message: 'Invoice not found' });

    const doc = normalizeInvoiceDoc(invoice.toObject({ virtuals: true }));
    res.json(doc);
  } catch (err) {
    console.error('GET /api/invoices/:id error', err);
    res.status(500).json({ message: err.message });
  }
});

const applyPaymentDeltaToLinkedInvoice = async (linkedId, deltaPaid) => {
  if (!linkedId || !mongoose.Types.ObjectId.isValid(linkedId)) return null;
  const linkedInv = await Invoice.findById(linkedId);
  if (!linkedInv) return null;

  const linkedTotal = Number(linkedInv.grand_total || linkedInv.total || 0);
  const currentPaid = Math.max(0, Number(linkedInv.amountPaid || 0));
  const nextPaid = Math.max(0, Math.round((currentPaid + deltaPaid) * 100) / 100);
  const nextBalance = Math.max(0, Math.round((linkedTotal - nextPaid) * 100) / 100);
  const nextStatus = (linkedTotal > 0 && nextBalance === 0)
    ? 'Paid'
    : (nextPaid > 0 ? 'Partial' : 'Unpaid');

  linkedInv.amountPaid = nextPaid;
  linkedInv.balance = nextBalance;
  linkedInv.status = nextStatus;
  await linkedInv.save();

  return {
    _id: linkedInv._id,
    invoiceNumber: linkedInv.invoice_number,
    total: linkedTotal,
    balance: nextBalance,
  };
};

function stripEmptyLinkedFields(data) {
  if (!data || typeof data !== 'object') return;
  for (const key of ['linkedInvoiceId', 'linked_invoice_id']) {
    const val = data[key];
    if (val === '' || val === null || val === undefined || (typeof val === 'string' && !/^[a-fA-F0-9]{24}$/.test(val.trim()))) {
      delete data[key];
    }
  }
  if (data.type !== 'Receipt') {
    for (const key of [
      'linkedInvoiceId', 'linked_invoice_id',
      'linkedInvoiceNumber', 'linked_invoice_number',
      'linkedInvoiceTotal', 'linked_invoice_total',
      'linkedInvoiceBalance', 'linked_invoice_balance',
      'paymentDate', 'payment_date',
      'paymentMode', 'payment_mode',
      'transactionRef', 'transaction_ref',
    ]) {
      if (data[key] === '' || data[key] === null || data[key] === undefined) {
        delete data[key];
      }
    }
  }
}

router.post('/', protectAdmin, async (req, res) => {
  try {
    const data = req.body;
    stripEmptyLinkedFields(data);
    if (!data.invoiceNumber) {
      data.invoiceNumber = await generateInvoiceNumber(data.type || 'Invoice');
    }

    if (data.type === 'Receipt') {
      const paidAmt = Math.max(0, Math.round((Number(data.amountPaid) || 0) * 100) / 100);
      const linkedInfo = await applyPaymentDeltaToLinkedInvoice(data.linkedInvoiceId, paidAmt);
      if (linkedInfo) {
        data.linked_invoice_id = linkedInfo._id;
        data.linked_invoice_number = linkedInfo.invoiceNumber;
        data.linked_invoice_total = linkedInfo.total;
        data.linked_invoice_balance = linkedInfo.balance;
        data.subTotal = paidAmt;
        data.total = paidAmt;
        data.grand_total = paidAmt;
        data.amountPaid = paidAmt;
        data.balance = 0;
        data.status = 'Paid';
      } else {
        const declaredTotal = Math.round((Number(data.total || data.grand_total || 0)) * 100) / 100;
        if (declaredTotal > 0 && paidAmt > declaredTotal) {
          return res.status(400).json({
            message: `Amount received (₹${paidAmt}) cannot exceed total amount (₹${declaredTotal}).`,
          });
        }
        const recTotal = declaredTotal > 0 ? declaredTotal : paidAmt;
        const recBal = Math.max(0, Math.round((recTotal - paidAmt) * 100) / 100);
        data.subTotal = recTotal;
        data.total = recTotal;
        data.grand_total = recTotal;
        data.amountPaid = paidAmt;
        data.balance = recBal;
        data.status = (recTotal > 0 && recBal === 0) ? 'Paid' : 'Payment Pending';
      }
      data.lineItems = [];
      const receipt = await Invoice.create(data);
      return res.status(201).json(normalizeInvoiceDoc(receipt.toObject({ virtuals: true })));
    }

    const totals = computeDocumentTotals(data);
    data.subTotal = totals.subTotal;
    data.total = totals.total;
    data.grand_total = totals.total;
    data.balance = totals.balance;
    const invoice = await Invoice.create(data);
    res.status(201).json(invoice);
  } catch (err) { res.status(400).json({ message: err.message }); }
});

router.put('/:id', protectAdmin, async (req, res) => {
  try {
    const allowed = await requireEditAuthorization({ req, res, entityType: 'Billing', entityId: req.params.id });
    if (!allowed) return;

    const reason = requireAuditReason(req, res);
    if (!reason) return;

    const data = req.body;
    stripEmptyLinkedFields(data);
    const existing = await Invoice.findById(req.params.id);
    if (!existing) return res.status(404).json({ message: 'Invoice not found' });
    const beforeDoc = existing.toObject({ virtuals: false });

    if (data.type === 'Receipt' || existing.type === 'Receipt') {
      const oldPaid = Math.max(0, Number(existing.amountPaid || 0));
      const newPaid = Math.max(0, Math.round((Number(data.amountPaid) || 0) * 100) / 100);
      const oldLinkedId = existing.linked_invoice_id ? String(existing.linked_invoice_id) : '';
      const newLinkedId = data.linkedInvoiceId ? String(data.linkedInvoiceId) : oldLinkedId;

      if (oldLinkedId && oldLinkedId !== newLinkedId) {
        await applyPaymentDeltaToLinkedInvoice(oldLinkedId, -oldPaid);
        const linkedInfo = await applyPaymentDeltaToLinkedInvoice(newLinkedId, newPaid);
        if (linkedInfo) {
          data.linked_invoice_id = linkedInfo._id;
          data.linked_invoice_number = linkedInfo.invoiceNumber;
          data.linked_invoice_total = linkedInfo.total;
          data.linked_invoice_balance = linkedInfo.balance;
        }
      } else if (newLinkedId) {
        const linkedInfo = await applyPaymentDeltaToLinkedInvoice(newLinkedId, newPaid - oldPaid);
        if (linkedInfo) {
          data.linked_invoice_id = linkedInfo._id;
          data.linked_invoice_number = linkedInfo.invoiceNumber;
          data.linked_invoice_total = linkedInfo.total;
          data.linked_invoice_balance = linkedInfo.balance;
        }
      }

      if (newLinkedId) {
        data.subTotal = newPaid;
        data.total = newPaid;
        data.grand_total = newPaid;
        data.amountPaid = newPaid;
        data.balance = 0;
        data.status = 'Paid';
      } else {
        const declaredTotal = Math.round((Number(data.total || data.grand_total || 0)) * 100) / 100;
        if (declaredTotal > 0 && newPaid > declaredTotal) {
          return res.status(400).json({
            message: `Amount received (₹${newPaid}) cannot exceed total amount (₹${declaredTotal}).`,
          });
        }
        const recTotal = declaredTotal > 0 ? declaredTotal : newPaid;
        const recBal = Math.max(0, Math.round((recTotal - newPaid) * 100) / 100);
        data.subTotal = recTotal;
        data.total = recTotal;
        data.grand_total = recTotal;
        data.amountPaid = newPaid;
        data.balance = recBal;
        data.status = (recTotal > 0 && recBal === 0) ? 'Paid' : 'Payment Pending';
      }

      const updatedReceipt = await Invoice.findByIdAndUpdate(req.params.id, data, { new: true, runValidators: true });
      await recordAuditLog({
        req,
        entityType: updatedReceipt.type || 'Receipt',
        entityId: updatedReceipt._id,
        beforeDoc,
        afterDoc: updatedReceipt.toObject({ virtuals: false }),
        action: 'EDIT',
        reason,
      });
      return res.json(normalizeInvoiceDoc(updatedReceipt.toObject({ virtuals: true })));
    }

    const totals = computeDocumentTotals(data);
    data.subTotal = totals.subTotal;
    data.total = totals.total;
    data.grand_total = totals.total;
    data.balance = totals.balance;
    const paid = Math.max(0, Number(data.amountPaid || 0));
    data.status = (totals.total > 0 && totals.balance <= 0) ? 'Paid' : (paid > 0 ? 'Partial' : 'Unpaid');
    const invoice = await Invoice.findByIdAndUpdate(req.params.id, data, { new: true, runValidators: true });
    if (!invoice) return res.status(404).json({ message: 'Invoice not found' });

    await recordAuditLog({
      req,
      entityType: invoice.type || 'Invoice',
      entityId: invoice._id,
      beforeDoc,
      afterDoc: invoice.toObject({ virtuals: false }),
      action: 'EDIT',
      reason,
    });

    res.json(normalizeInvoiceDoc(invoice.toObject({ virtuals: true })));
  } catch (err) { res.status(400).json({ message: err.message }); }
});

// PATCH /api/invoices/:id/payment — record/update client payment and recalculate balance & status
router.patch('/:id/payment', protectAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: 'Invalid invoice ID' });
    }
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ message: 'Invoice not found' });

    const total = Number(invoice.grand_total || invoice.total || 0);
    const currentPaid = Math.max(0, Number(invoice.amountPaid || 0));

    let nextPaid = currentPaid;
    if (req.body.paymentAdded !== undefined && req.body.paymentAdded !== '') {
      const added = Number(req.body.paymentAdded);
      if (isNaN(added) || added < 0) {
        return res.status(400).json({ message: 'Payment amount must be 0 or greater' });
      }
      nextPaid = Math.round((currentPaid + added) * 100) / 100;
    } else if (req.body.amountPaid !== undefined && req.body.amountPaid !== '') {
      const explicit = Number(req.body.amountPaid);
      if (isNaN(explicit) || explicit < 0) {
        return res.status(400).json({ message: 'Total paid must be 0 or greater' });
      }
      nextPaid = Math.round(explicit * 100) / 100;
    } else {
      return res.status(400).json({ message: 'Payment amount is required' });
    }

    const nextBalance = Math.max(0, Math.round((total - nextPaid) * 100) / 100);
    const nextStatus = (total > 0 && nextBalance === 0)
      ? 'Paid'
      : (nextPaid > 0 ? 'Partial' : 'Unpaid');

    invoice.amountPaid = nextPaid;
    invoice.balance = nextBalance;
    invoice.status = nextStatus;
    if (req.body.notes !== undefined && req.body.notes.trim() !== '') {
      invoice.notes = req.body.notes.trim();
    }

    await invoice.save();
    res.json(normalizeInvoiceDoc(invoice.toObject({ virtuals: true })));
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

router.delete('/:id', protectAdmin, async (req, res) => {
  try {
    const reason = requireAuditReason(req, res);
    if (!reason) return;

    const invoice = await Invoice.findByIdAndDelete(req.params.id);
    if (!invoice) return res.status(404).json({ message: 'Invoice not found' });

    if (invoice.type === 'Receipt' && invoice.linked_invoice_id && Number(invoice.amountPaid) > 0) {
      await applyPaymentDeltaToLinkedInvoice(invoice.linked_invoice_id, -Number(invoice.amountPaid));
    }

    await recordAuditLog({
      req,
      entityType: invoice.type || 'Invoice',
      entityId: invoice._id,
      beforeDoc: invoice.toObject({ virtuals: false }),
      action: 'DELETE',
      reason,
    });

    res.json({ message: 'Invoice deleted' });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

module.exports = router;
