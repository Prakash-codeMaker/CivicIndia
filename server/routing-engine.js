import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authenticate, requireRole } from './auth-service.js';

const DB_PATH = path.join(process.cwd(), 'server', 'routing-db.json');

const defaultDepartments = [
  { id: 'roads', name: 'Roads & Infrastructure', keywords: ['pothole', 'road', 'street', 'infrastructure'] },
  { id: 'sanitation', name: 'Sanitation', keywords: ['garbage', 'waste', 'trash', 'sanitation'] },
  { id: 'lighting', name: 'Street Lighting', keywords: ['light', 'street-light', 'lamp'] },
  { id: 'health', name: 'Public Health', keywords: ['mosquito', 'health', 'clinic'] },
];

const readDB = () => {
  try {
    const value = JSON.parse(fs.readFileSync(DB_PATH, 'utf8') || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};
const writeDB = (arr) => {
  try {
    fs.writeFileSync(DB_PATH, JSON.stringify(arr.slice(-5000), null, 2), 'utf8');
  } catch (error) {
    console.error('routing-db write failed', error);
    throw error;
  }
};

const assignDepartment = (issueType, labels = []) => {
  const text = `${issueType || ''} ${labels.join(' ')}`.toLowerCase();
  const scores = defaultDepartments.map(department => ({
    id: department.id,
    score: department.keywords.reduce((sum, keyword) => sum + (text.includes(keyword) ? 1 : 0), 0),
  }));
  scores.sort((a, b) => b.score - a.score);
  return scores[0].score > 0 ? scores[0].id : 'general';
};

const app = express();
app.use(express.json({ limit: '50kb' }));

app.post('/assign', authenticate, requireRole('admin', 'department_admin', 'department_head'), (req, res) => {
  const { reportId, issueType = '', labels = [], priority = 'normal' } = req.body || {};
  if (typeof reportId !== 'string' || !reportId.trim() || reportId.length > 128) {
    return res.status(400).json({ error: 'reportId must be a non-empty string of at most 128 characters' });
  }
  if (typeof issueType !== 'string' || issueType.length > 200 ||
      !Array.isArray(labels) || labels.length > 50 ||
      labels.some(label => typeof label !== 'string' || label.length > 60)) {
    return res.status(400).json({ error: 'Invalid issueType or labels' });
  }
  if (!['low', 'normal', 'high'].includes(priority)) {
    return res.status(400).json({ error: 'priority must be low, normal, or high' });
  }

  const dept = assignDepartment(issueType, labels);
  if (req.userRole !== 'admin' && req.userDepartmentId !== dept) {
    return res.status(403).json({ error: 'Forbidden for this department' });
  }

  const db = readDB();
  if (db.some(entry => entry.id === reportId)) {
    return res.status(409).json({ error: 'Report already has a routing assignment' });
  }

  const dueDays = priority === 'high' ? 2 : priority === 'low' ? 14 : 7;
  const due = new Date(Date.now() + dueDays * 24 * 60 * 60 * 1000).toISOString();
  const entry = {
    id: reportId,
    department: dept,
    assignedAt: new Date().toISOString(),
    due,
    status: 'assigned',
  };
  db.push(entry);
  writeDB(db);
  return res.json({ ok: true, assignment: entry });
});

app.get('/sla/:reportId', authenticate, requireRole('admin', 'department_admin', 'department_head'), (req, res) => {
  const entry = readDB().find(item => item.id === req.params.reportId);
  if (!entry) return res.status(404).json({ error: 'not found' });
  if (req.userRole !== 'admin' && req.userDepartmentId !== entry.department) {
    return res.status(403).json({ error: 'Forbidden for this department' });
  }
  const overdue = Date.now() > new Date(entry.due).getTime();
  return res.json({ ok: true, entry, overdue });
});

app.post('/detect-duplicate', authenticate, requireRole('admin', 'department_admin', 'department_head'), (req, res) => {
  const { labels = [], location = '' } = req.body || {};
  if (!Array.isArray(labels) || labels.length > 50 ||
      labels.some(label => typeof label !== 'string' || label.length > 60) ||
      typeof location !== 'string' || location.length > 300) {
    return res.status(400).json({ error: 'Invalid labels or location' });
  }
  const db = readDB();
  const normalized = labels.map(label => label.toLowerCase()).sort().join('|');
  const duplicate = db.find(item =>
    (item.department === req.userDepartmentId || req.userRole === 'admin') &&
    normalized === (item.labels || []).map(label => String(label).toLowerCase()).sort().join('|') &&
    location && item.location && String(item.location).includes(location)
  );
  return res.json({ ok: true, duplicate: !!duplicate, duplicateId: duplicate ? duplicate.id : null });
});

app.get('/assignments', authenticate, requireRole('admin'), (req, res) => {
  return res.json({ ok: true, assignments: readDB().slice().reverse() });
});

app.post('/assignments/:id/reassign', authenticate, requireRole('admin'), (req, res) => {
  const { department } = req.body || {};
  if (typeof department !== 'string' || !defaultDepartments.some(item => item.id === department)) {
    return res.status(400).json({ error: 'Invalid department' });
  }
  const db = readDB();
  const index = db.findIndex(item => item.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'not found' });
  db[index].department = department;
  db[index].reassignedAt = new Date().toISOString();
  writeDB(db);
  return res.json({ ok: true, assignment: db[index] });
});

app.post('/assignments/:id/mark-reviewed', authenticate, requireRole('admin', 'department_admin', 'department_head'), (req, res) => {
  const db = readDB();
  const index = db.findIndex(item => item.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'not found' });
  if (req.userRole !== 'admin' && req.userDepartmentId !== db[index].department) {
    return res.status(403).json({ error: 'Forbidden for this department' });
  }
  db[index].reviewed = true;
  db[index].reviewedAt = new Date().toISOString();
  writeDB(db);
  return res.json({ ok: true, assignment: db[index] });
});

const port = process.env.ROUTING_PORT || 5140;
const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] === __filename) {
  app.listen(port, process.env.SERVICE_HOST || '127.0.0.1', () => {
    console.log(`Routing engine listening on ${process.env.SERVICE_HOST || '127.0.0.1'}:${port}`);
  });
}

export { app, assignDepartment };
