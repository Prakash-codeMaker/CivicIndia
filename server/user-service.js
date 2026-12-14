import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import rateLimit from 'express-rate-limit';
import { authenticate } from './auth-service.js';

const DB_PATH = path.join(process.cwd(), 'server', 'users.json');

const readDB = () => {
  try {
    const value = JSON.parse(fs.readFileSync(DB_PATH, 'utf8') || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};
const writeDB = (arr) => {
  fs.writeFileSync(DB_PATH, JSON.stringify(arr.slice(-10_000), null, 2), 'utf8');
};

export const computeTrustScore = (user) => {
  let score = 10;
  if (user.phoneVerified) score += 10;
  if (user.aadhaarVerified) score += 20;
  if (user.inPersonVerified) score += 40;
  const reports = user.reports || [];
  const accepted = reports.filter(report => report.status === 'resolved' || report.verified === true).length;
  const accuracy = reports.length ? accepted / reports.length : 0.5;
  score += Math.round(accuracy * 20);
  return Math.min(100, score);
};

export const assignBadges = (user) => {
  const score = computeTrustScore(user);
  const badges = [];
  if (user.reports && user.reports.length >= 50 && score >= 60) badges.push('Veteran Reporter');
  if (score > 80) badges.push('Trusted Reporter');
  if (user.inPersonVerified) badges.push('Verified In-Person');
  return badges;
};

const app = express();
app.use(express.json({ limit: '50kb' }));
const userLimiter = rateLimit({ windowMs: 60_000, max: 30, standardHeaders: true, legacyHeaders: false });

const requireSelf = (req, res, id) => {
  if (typeof id !== 'string' || id !== req.userId) {
    res.status(403).json({ error: 'You can only access your own user record' });
    return false;
  }
  return true;
};

app.post('/user', authenticate, userLimiter, (req, res) => {
  const { id, name, phone } = req.body || {};
  if (!requireSelf(req, res, id)) return;
  if ((name !== undefined && (typeof name !== 'string' || name.length > 100)) ||
      (phone !== undefined && (typeof phone !== 'string' || phone.length > 30))) {
    return res.status(400).json({ error: 'Invalid profile fields' });
  }
  const db = readDB();
  let user = db.find(item => item.id === id);
  if (!user) {
    user = { id, name: name || '', phone: phone || '', createdAt: new Date().toISOString(), reports: [] };
    db.push(user);
  } else {
    if (name !== undefined) user.name = name;
    if (phone !== undefined) user.phone = phone;
  }
  writeDB(db);
  return res.json({ ok: true, user: { id: user.id, name: user.name, phone: user.phone } });
});

// Mock verification is disabled until proof is checked by a real OTP / identity provider.
for (const route of ['/verify/phone', '/verify/aadhaar', '/verify/inperson', '/verify-id']) {
  app.post(route, authenticate, userLimiter, (req, res) => {
    return res.status(503).json({ ok: false, error: 'Verification is not configured; no verification state was changed.' });
  });
}

app.post('/user/:id/report', authenticate, userLimiter, (req, res) => {
  const { id } = req.params;
  if (!requireSelf(req, res, id)) return;
  const { reportId } = req.body || {};
  if (typeof reportId !== 'string' || !reportId.trim() || reportId.length > 128) {
    return res.status(400).json({ error: 'Valid reportId required' });
  }
  const db = readDB();
  const user = db.find(item => item.id === id);
  if (!user) return res.status(404).json({ error: 'not found' });
  user.reports = user.reports || [];
  if (user.reports.some(report => report.reportId === reportId)) {
    return res.status(409).json({ error: 'Report already recorded' });
  }
  // A user cannot set status=resolved or verified=true to inflate their own trust score.
  user.reports.push({ reportId, status: 'submitted', verified: false, time: new Date().toISOString() });
  writeDB(db);
  return res.json({ ok: true });
});

app.get('/user/:id', authenticate, userLimiter, (req, res) => {
  const id = req.params.id;
  if (!requireSelf(req, res, id)) return;
  const db = readDB();
  const user = db.find(item => item.id === id);
  if (!user) return res.status(404).json({ error: 'not found' });
  const score = computeTrustScore(user);
  const badges = assignBadges(user);
  const limit = score > 60 ? 10 : 2;
  return res.json({ ok: true, user: { id: user.id, name: user.name, phone: user.phone, score, badges, limit } });
});

const port = process.env.USER_SERVICE_PORT || 5150;
const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] === __filename) {
  app.listen(port, process.env.SERVICE_HOST || '127.0.0.1', () => {
    console.log(`User service listening on ${process.env.SERVICE_HOST || '127.0.0.1'}:${port}`);
  });
}

export { app };
export default app;
