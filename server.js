const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const QuotationFile = require('./models/QuotationFile');
require('dotenv').config();

const app = express();

// Cached MongoDB Connection for Serverless (Vercel) & Local
const MONGO_URI = process.env.MONGO_URI;
let cachedDb = null;

const connectDB = async () => {
  if (!MONGO_URI) {
    throw new Error('MONGO_URI environment variable is required');
  }
  if (cachedDb && mongoose.connection.readyState >= 1) {
    return cachedDb;
  }
  try {
    const conn = await mongoose.connect(MONGO_URI, {
      serverSelectionTimeoutMS: 15000,
    });
    cachedDb = conn;
    console.log('MongoDB connected successfully');
    return conn;
  } catch (err) {
    console.error('MongoDB connection error:', err.message);
    throw err;
  }
};

// Allowed Origins for CORS (configured frontend origins + Vercel previews + localhost)
const configuredOrigins = (process.env.CLIENT_URL || '')
  .split(',')
  .map(o => o.trim().replace(/\/+$/, ''))
  .filter(o => o && o !== '*');

const allowedOrigins = new Set([
  ...configuredOrigins,
  'https://archify-buildify.vercel.app',
  'http://localhost:5173',
  'http://localhost:3000',
  'http://localhost:5000',
]);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no Origin header (server-to-server, curl, direct browser PDF opens)
      if (!origin) return callback(null, true);
      const cleanOrigin = origin.replace(/\/+$/, '');
      const isVercelPreview = /^https:\/\/[a-zA-Z0-9-]+\.vercel\.app$/.test(cleanOrigin);
      const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(cleanOrigin);
      if (isVercelPreview || isLocalhost || allowedOrigins.has(cleanOrigin)) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} not allowed by CORS`), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Audit-Reason', 'X-Edit-Token']
  })
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Uploads Directories (handles local and Vercel /tmp)
const localUploads = path.join(__dirname, 'uploads');
const localQuotations = path.join(__dirname, 'uploads', 'quotations');
const tmpQuotations = path.join('/tmp', 'uploads', 'quotations');

[localUploads, localQuotations].forEach(dir => {
  if (!fs.existsSync(dir)) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
  }
});

// Flexible static & MongoDB file handler for quotations & uploads
app.use(['/uploads', '/uploads/quotations', '/uploads/quotations/uploads', '/uploads/uploads'], async (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  let decodedPath = req.path;
  try { decodedPath = decodeURIComponent(req.path); } catch (e) {}
  const filename = path.basename(decodedPath);
  if (!filename || filename === '/' || filename === '.') return next();

  const candidates = [
    path.join(localQuotations, filename),
    path.join(localUploads, filename),
    path.join(tmpQuotations, filename),
  ];

  for (const cand of candidates) {
    if (fs.existsSync(cand)) {
      return res.sendFile(cand);
    }
  }

  // Fallback to MongoDB Atlas stored QuotationFile (persists across Vercel & localhost)
  try {
    await connectDB();
    const fileDoc = await QuotationFile.findOne({ filename });
    if (fileDoc && fileDoc.data) {
      res.setHeader('Content-Type', fileDoc.contentType || 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename.replace(/"/g, '')}"`);
      return res.send(fileDoc.data);
    }
  } catch (err) {
    console.error('MongoDB file fetch error:', err.message);
  }

  next();
});

app.use('/uploads', express.static(localUploads));
app.use('/uploads/quotations', express.static(localQuotations));

// Root Healthcheck & Welcome Routes
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Archify & Buildify Backend API is running on Vercel',
    time: new Date().toISOString()
  });
});

app.get('/api', (req, res) => {
  res.json({
    status: 'ok',
    message: 'Archify & Buildify API endpoints available at /api/*',
  });
});

// Database connection middleware for all API requests
app.use(async (req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (err) {
    res.status(500).json({ message: 'Database connection failed', error: err.message });
  }
});

// Routes
app.use('/api/auth',        require('./routes/auth'));
app.use('/api/clients',     require('./routes/clients'));
app.use('/api/staffs',      require('./routes/staffs'));
app.use('/api/leads',       require('./routes/leads'));
app.use('/api/projects',    require('./routes/projects'));
app.use('/api/invoices',    require('./routes/invoices'));
app.use('/api/attendance',  require('./routes/attendance'));
app.use('/api/employees',   require('./routes/employees'));
app.use('/api/dashboard',   require('./routes/dashboard'));
app.use('/api/departments', require('./routes/departments'));
app.use('/api/audit-logs',  require('./routes/auditLogs'));

// Start local server if not in Vercel serverless environment
if (!process.env.VERCEL) {
  const PORT = process.env.PORT || 5000;
  connectDB().then(() => {
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  }).catch(err => {
    console.error('Startup MongoDB connection error:', err.message);
  });
}

module.exports = app;
