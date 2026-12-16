const mongoose = require('mongoose');

const quotationFileSchema = new mongoose.Schema({
  filename:    { type: String, required: true, unique: true, index: true },
  contentType: { type: String, default: 'application/pdf' },
  data:        { type: Buffer, required: true },
}, { timestamps: true });

module.exports = mongoose.model('QuotationFile', quotationFileSchema);
