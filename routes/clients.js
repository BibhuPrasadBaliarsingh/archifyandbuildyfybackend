const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const Client = require('../models/Client');
const Invoice = require('../models/Invoice');
const QuotationFile = require('../models/QuotationFile');
const { protectAdmin } = require('../middleware/auth');
const { sendExcel, formatDate } = require('../utils/export');
const { requireAuditReason, requireEditAuthorization, recordAuditLog } = require('../utils/auditLogger');
const { generateNextDocumentNumber } = require('../utils/documentNumber');

const fs = require('fs');

const getUploadDir = () => {
  const isVercel = Boolean(process.env.VERCEL);
  const targetDir = isVercel
    ? path.join('/tmp', 'uploads', 'quotations')
    : path.join(__dirname, '../uploads/quotations');
  if (!fs.existsSync(targetDir)) {
    try {
      fs.mkdirSync(targetDir, { recursive: true });
    } catch (e) {
      // directory may already exist
    }
  }
  return targetDir;
};

// Use memoryStorage so files persist in MongoDB Atlas (works on both Vercel & localhost)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const persistQuotationFile = async (file) => {
  if (!file) return '';
  const safeOriginal = (file.originalname || 'quotation.pdf').replace(/[\\/]/g, '_');
  const filename = `${Date.now()}_${safeOriginal}`;

  // Store binary PDF directly in MongoDB Atlas so Vercel & localhost always serve it reliably
  await QuotationFile.findOneAndUpdate(
    { filename },
    { filename, contentType: file.mimetype || 'application/pdf', data: file.buffer },
    { upsert: true, new: true }
  );

  // Also write local disk copy when not on Vercel serverless
  if (!process.env.VERCEL) {
    try {
      fs.writeFileSync(path.join(getUploadDir(), filename), file.buffer);
    } catch (e) {
      // ignore local disk cache write failures
    }
  }

  return filename;
};

// GET all clients
router.get('/', protectAdmin, async (req, res) => {
  try {
    const clients = await Client.find().sort({ createdAt: -1 });
    res.json(clients);
  } catch (err) { res.status(500).json({ message: err.message }); }
});

router.get('/export', protectAdmin, async (req, res) => {
  try {
    const clients = await Client.find().sort({ createdAt: -1 });
    const headers = ['ID', 'Full Name', 'Date of Registration', 'Contact Number', 'WhatsApp Number', 'Address', 'Site Location', 'Services', 'Quotation URL'];
    const rows = clients.map(client => [
      client._id?.toString(),
      client.fullname,
      formatDate(client.dor),
      client.contact_number,
      client.whatsapp_number,
      client.address,
      client.site_location || '',
      (client.services || []).join(', '),
      client.quotation ? `${req.protocol}://${req.get('host')}/uploads/quotations/${client.quotation}` : '',
    ]);
    sendExcel(res, 'clients.xls', headers, rows);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET single client
router.get('/:id', protectAdmin, async (req, res) => {
  try {
    const client = await Client.findById(req.params.id);
    if (!client) return res.status(404).json({ message: 'Client not found' });
    res.json(client);
  } catch (err) { res.status(500).json({ message: err.message }); }
});

// POST create client
router.post('/', protectAdmin, upload.single('quotation'), async (req, res) => {
  try {
    const data = { ...req.body };
    if (req.file) {
      data.quotation = await persistQuotationFile(req.file);
    }

    // Ensure valid Date of Registration
    if (!data.dor || data.dor === '' || data.dor === 'null' || data.dor === 'undefined') {
      data.dor = new Date();
    }

    const rawServices = data.services || data['services[]'] || [];
    data.services = Array.isArray(rawServices) ? rawServices : (typeof rawServices === 'string' ? [rawServices] : []);
    delete data['services[]'];

    const client = await Client.create(data);

    // If a quotation was generated digitally, also record it in Invoices & Quotations
    if (data.createQuotationRecord === 'true' && (Number(data.grandTotal) > 0 || Number(data.totalArea) > 0)) {
      try {
        let invoiceNumber = (data.quotationNumber && String(data.quotationNumber).trim()) || '';
        if (!invoiceNumber || await Invoice.exists({ invoice_number: invoiceNumber })) {
          invoiceNumber = await generateNextDocumentNumber(Invoice, 'Quotation');
        }
        const totalAmt = Number(data.grandTotal) || 0;
        let parsedExtraFloors = [];
        if (data.extraFloors) {
          try {
            const raw = typeof data.extraFloors === 'string' ? JSON.parse(data.extraFloors) : data.extraFloors;
            if (Array.isArray(raw)) {
              parsedExtraFloors = raw
                .map(f => ({ label: String(f.label || '').trim(), area: Number(f.area) || 0 }))
                .filter(f => f.label && f.area > 0);
            }
          } catch (e) {}
        }

        await Invoice.create({
          type: 'Quotation',
          invoice_number: invoiceNumber,
          client_name: client.fullname,
          client_contact: client.contact_number,
          client_address: client.address,
          project_location: client.site_location || data.site_location || '',
          site_location: client.site_location || data.site_location || '',
          quotation_date: new Date(),
          valid_date: data.validUpto ? new Date(data.validUpto) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          plan_type: data.planType || '2D Plan as per Vaastu',
          ground: Number(data.ground) || 0,
          first: Number(data.first) || 0,
          second: Number(data.second) || 0,
          third: Number(data.third) || 0,
          fourth: Number(data.fourth) || 0,
          fifth: Number(data.fifth) || 0,
          extra_floors: parsedExtraFloors,
          total_area: Number(data.totalArea) || 0,
          unit_price: Number(data.unitPrice) || 0,
          grand_total: totalAmt,
          subTotal: totalAmt,
          amountPaid: 0,
          balance: totalAmt,
          status: totalAmt > 0 ? 'Unpaid' : 'Paid',
          notes: data.notes || '',
        });
      } catch (invErr) {
        console.error('Linked quotation invoice error:', invErr.message);
      }
    }

    res.status(201).json(client);
  } catch (err) { res.status(400).json({ message: err.message }); }
});

// PUT update client
router.put('/:id', protectAdmin, upload.single('quotation'), async (req, res) => {
  try {
    const allowed = await requireEditAuthorization({ req, res, entityType: 'Client', entityId: req.params.id });
    if (!allowed) return;

    const reason = requireAuditReason(req, res);
    if (!reason) return;

    const beforeDoc = await Client.findById(req.params.id).lean();
    if (!beforeDoc) return res.status(404).json({ message: 'Client not found' });

    const data = { ...req.body };
    if (req.file) {
      data.quotation = await persistQuotationFile(req.file);
    }

    if (!data.dor || data.dor === '' || data.dor === 'null' || data.dor === 'undefined') {
      delete data.dor;
    }

    const rawServices = data.services || data['services[]'] || [];
    data.services = Array.isArray(rawServices) ? rawServices : (typeof rawServices === 'string' ? [rawServices] : []);
    delete data['services[]'];

    const client = await Client.findByIdAndUpdate(req.params.id, data, { new: true, runValidators: true });
    if (!client) return res.status(404).json({ message: 'Client not found' });

    await recordAuditLog({
      req,
      entityType: 'Client',
      entityId: client._id,
      beforeDoc,
      afterDoc: client.toObject(),
      action: 'EDIT',
      reason,
    });

    res.json(client);
  } catch (err) { res.status(400).json({ message: err.message }); }
});

// DELETE client
router.delete('/:id', protectAdmin, async (req, res) => {
  try {
    const reason = requireAuditReason(req, res);
    if (!reason) return;

    const client = await Client.findByIdAndDelete(req.params.id);
    if (!client) return res.status(404).json({ message: 'Client not found' });

    await recordAuditLog({
      req,
      entityType: 'Client',
      entityId: client._id,
      beforeDoc: client.toObject(),
      action: 'DELETE',
      reason,
    });

    res.json({ message: 'Client deleted' });
  } catch (err) { res.status(500).json({ message: err.message }); }
});

module.exports = router;
