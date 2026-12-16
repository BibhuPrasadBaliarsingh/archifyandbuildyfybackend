const TYPE_PREFIXES = {
  Quotation: 'QUO',
  Invoice: 'INV',
  Receipt: 'REC',
};

/**
 * Generate next sequential document number using distinct type prefixes
 * (e.g. QUO-2026-0001, INV-2026-0001, REC-2026-0001) by finding the highest
 * numeric suffix currently in use for that type and year.
 * Avoids countDocuments() + 1 collisions after deletions.
 */
async function generateNextDocumentNumber(InvoiceModel, type = 'Invoice') {
  const year = new Date().getFullYear();
  const code = TYPE_PREFIXES[type] || 'INV';
  const prefix = `${code}-${year}-`;
  const existingDocs = await InvoiceModel.find({
    type,
    invoice_number: { $regex: `^${prefix}` },
  })
    .select('invoice_number')
    .lean();

  let maxSeq = 0;
  for (const doc of existingDocs) {
    const raw = String(doc.invoice_number || '');
    const suffix = raw.slice(prefix.length);
    const num = parseInt(suffix, 10);
    if (!Number.isNaN(num) && num > maxSeq) {
      maxSeq = num;
    }
  }

  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

module.exports = { generateNextDocumentNumber, TYPE_PREFIXES };
