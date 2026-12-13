import express, { json } from 'express';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authenticate, requireRole } from './auth-service.js';

const DEPT_DB = join(process.cwd(), 'server', 'departments.json');
const ROUTING_DB = join(process.cwd(), 'server', 'routing-db.json');

const read = (file) => {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8') || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};
const write = (file, value) => {
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
};

const escalateAssignments = () => {
  const routing = read(ROUTING_DB);
  const escalated = [];
  const now = Date.now();
  for (const assignment of routing) {
    if (!assignment.due) continue;
    if (assignment.status === 'assigned' && !assignment.reviewed && new Date(assignment.due).getTime() < now) {
      assignment.escalated = true;
      assignment.escalatedAt = new Date().toISOString();
      escalated.push(assignment);
    }
  }
  write(ROUTING_DB, routing);
  return escalated;
};

const app = express();
app.use(json({ limit: '50kb' }));

// Department names are non-sensitive static configuration.
app.get('/departments', (req, res) => {
  return res.json({ ok: true, departments: read(DEPT_DB) });
});

app.get('/department/:id/stats', authenticate, requireRole('admin', 'department_admin', 'department_head'), (req, res) => {
  const { id } = req.params;
  if (req.userRole !== 'admin' && req.userDepartmentId !== id) {
    return res.status(403).json({ error: 'Forbidden for this department' });
  }
  const assignments = read(ROUTING_DB).filter(item => item.department === id);
  const total = assignments.length;
  const overdue = assignments.filter(item =>
    new Date(item.due).getTime() < Date.now() && item.status !== 'resolved'
  ).length;
  const resolved = assignments.filter(item => item.status === 'resolved' && item.resolvedAt);
  const avgResolution = resolved.length
    ? Math.round(resolved.reduce((sum, item) =>
        sum + (new Date(item.resolvedAt).getTime() - new Date(item.assignedAt).getTime()), 0
      ) / resolved.length / (1000 * 60 * 60 * 24))
    : 0;
  return res.json({ ok: true, stats: { total, overdue, avgResolution } });
});

app.post('/department/:id/respond', authenticate, requireRole('admin', 'department_admin', 'department_head'), (req, res) => {
  const { id } = req.params;
  const { reportId, status } = req.body || {};
  if (typeof reportId !== 'string' || !reportId.trim()) {
    return res.status(400).json({ error: 'missing reportId' });
  }
  const allowedStatuses = new Set(['assigned', 'in_progress', 'resolved', 'escalated', 'reopened', 'cancelled']);
  if (typeof status !== 'string' || !allowedStatuses.has(status)) {
    return res.status(400).json({ error: 'Invalid assignment status' });
  }
  if (req.userRole !== 'admin' && req.userDepartmentId !== id) {
    return res.status(403).json({ error: 'Forbidden for this department' });
  }

  const routing = read(ROUTING_DB);
  const index = routing.findIndex(item => String(item.id) === reportId);
  if (index === -1) return res.status(404).json({ error: 'not found' });
  if (routing[index].department !== id) {
    return res.status(403).json({ error: 'Assignment does not belong to this department' });
  }
  routing[index].status = status;
  if (status === 'resolved') routing[index].resolvedAt = new Date().toISOString();
  write(ROUTING_DB, routing);
  return res.json({ ok: true, assignment: routing[index] });
});

app.post('/escalate', authenticate, requireRole('admin'), (req, res) => {
  const escalated = escalateAssignments();
  return res.json({ ok: true, escalated });
});

const port = process.env.DEPARTMENT_SERVICE_PORT || 5160;
const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] === __filename) {
  app.listen(port, process.env.SERVICE_HOST || '127.0.0.1', () => {
    console.log(`Department service listening on ${process.env.SERVICE_HOST || '127.0.0.1'}:${port}`);
  });
}

export { app, escalateAssignments };
export default app;
