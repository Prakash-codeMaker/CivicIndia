import express from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import * as exifr from 'exifr';
import { fileURLToPath } from 'node:url';
import { authenticate, requireRole } from './auth-service.js';

const app = express();
app.use(express.json({ limit: '32kb' }));

const MAX_FILE_SIZE = 8 * 1024 * 1024;
const MAX_INPUT_PIXELS = 25_000_000;
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif', 'avif', 'tiff']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 6, fields: 5, fieldSize: 4096, fieldNameSize: 100, parts: 15 },
});
const analyzeLimiter = rateLimit({ windowMs: 60_000, max: 15, standardHeaders: true, legacyHeaders: false });
const compareLimiter = rateLimit({ windowMs: 60_000, max: 5, standardHeaders: true, legacyHeaders: false });
const DB_PATH = path.join(process.cwd(), 'server', 'cv-db.json');

const readDB = () => {
  try {
    const value = JSON.parse(fs.readFileSync(DB_PATH, 'utf8') || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};
const writeDB = (arr) => {
  fs.writeFileSync(DB_PATH, JSON.stringify(arr.slice(-2000), null, 2), 'utf8');
};

const safeSharp = buffer => sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });

// Mock detector only: this is a size-based placeholder, not a real computer-vision model.
const detectObjects = async (buffer) => {
  const size = buffer.length || 0;
  const detections = [];
  if (size > 200_000) {
    detections.push({ label: 'pothole', confidence: 0.82 });
    detections.push({ label: 'debris', confidence: 0.45 });
  } else if (size > 40_000) {
    detections.push({ label: 'graffiti', confidence: 0.7 });
  } else {
    detections.push({ label: 'street-light', confidence: 0.4 });
  }
  const severity = Math.min(1, detections.reduce((sum, item) => sum + item.confidence, 0) / 2 + (size > 200_000 ? 0.1 : 0));
  return { detections, severity };
};

const tryExif = async (buffer) => {
  try {
    const exif = await exifr.parse(buffer, { gps: true });
    if (!exif) return null;
    return { lat: exif.latitude, lon: exif.longitude, date: exif.DateTimeOriginal || exif.CreateDate };
  } catch {
    return null;
  }
};

app.post('/analyze', authenticate, analyzeLimiter, upload.array('photos', 6), async (req, res) => {
  try {
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ ok: false, error: 'Upload image files; remote image URLs are not accepted.' });

    const results = [];
    for (const file of files) {
      const buffer = file.buffer;
      const metadata = await safeSharp(buffer).metadata();
      const pixels = (metadata.width || 0) * (metadata.height || 0);
      if (!ALLOWED_FORMATS.has(metadata.format) || !pixels || pixels > MAX_INPUT_PIXELS) {
        results.push({ ok: false, name: path.basename(file.originalname || 'upload'), error: 'Unsupported image format or dimensions.' });
        continue;
      }

      const detected = await detectObjects(buffer);
      const exif = await tryExif(buffer);
      results.push({
        ok: true,
        name: path.basename(file.originalname || 'upload'),
        detections: detected.detections,
        severity: detected.severity,
        exif,
      });
    }

    // Persist only non-sensitive analysis output; EXIF may contain precise location metadata.
    const db = readDB();
    db.push({
      id: Date.now(),
      timestamp: new Date().toISOString(),
      results: results.map(item => ({
        ok: item.ok,
        name: item.name,
        detections: item.detections,
        severity: item.severity,
        error: item.error,
      })),
    });
    writeDB(db);
    return res.json({ ok: true, results });
  } catch (error) {
    console.error('cv analyze error', error);
    return res.status(500).json({ ok: false, error: 'internal' });
  }
});

// Face matching is deliberately disabled: pixel similarity is not identity verification.
app.post('/compare-faces', authenticate, compareLimiter, (req, res) => {
  return res.status(501).json({
    ok: false,
    error: 'Identity comparison is unavailable until a validated identity-verification provider is configured.',
  });
});

app.post('/batch-process', authenticate, requireRole('admin'), (req, res) => {
  return res.status(501).json({ ok: false, message: 'Batch processing is not configured.' });
});

const port = process.env.CV_SERVICE_PORT || 5130;
const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] === __filename) {
  app.listen(port, process.env.SERVICE_HOST || '127.0.0.1', () => {
    console.log(`CV service listening on ${process.env.SERVICE_HOST || '127.0.0.1'}:${port}`);
  });
}

export { app, detectObjects, tryExif };
export default app;
