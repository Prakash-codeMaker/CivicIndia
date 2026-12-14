import express from 'express';
import rateLimit from 'express-rate-limit';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { getDatabase } from './database.js';

const app = express();
app.use(express.json({ limit: '100kb' }));

const SESSION_TIMEOUT = 60 * 60 * 1000;
const PASSWORD_MIN_LENGTH = 12;
const scryptAsync = promisify(crypto.scrypt);
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Try again later.' }
});

const generateToken = () => crypto.randomBytes(32).toString('hex');

const hashPassword = async (password) => {
  const salt = crypto.randomBytes(16);
  const derived = Buffer.from(await scryptAsync(password, salt, 64));
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
};

const verifyPassword = async (password, encodedHash) => {
  if (typeof encodedHash !== 'string') return false;
  const [scheme, saltHex, hashHex] = encodedHash.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (salt.length !== 16 || expected.length !== 64) return false;

  const actual = Buffer.from(await scryptAsync(password, salt, expected.length));
  return crypto.timingSafeEqual(actual, expected);
};

const checkSession = async (sessionId) => {
  const db = await getDatabase();
  const sessions = await db.query('SELECT * FROM sessions WHERE id = ?', [sessionId]);
  if (sessions.length === 0) return null;

  const session = sessions[0];
  if (session.expires_at < Date.now()) {
    await db.run('DELETE FROM sessions WHERE id = ?', [sessionId]);
    return null;
  }
  return session;
};

export const authenticate = async (req, res, next) => {
  const sessionId = req.headers['x-session-id'];
  if (!sessionId || typeof sessionId !== 'string') {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const session = await checkSession(sessionId);
    if (!session) return res.status(401).json({ error: 'Session expired' });
    req.userId = session.user_id;
    next();
  } catch (error) {
    next(error);
  }
};

export const requireRole = (...roles) => async (req, res, next) => {
  try {
    if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
    const db = await getDatabase();
    const users = await db.query(
      'SELECT role, department_id FROM users WHERE id = ?',
      [req.userId]
    );
    if (users.length === 0 || !roles.includes(users[0].role)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    req.userRole = users[0].role;
    req.userDepartmentId = users[0].department_id;
    next();
  } catch (error) {
    next(error);
  }
};

app.get('/', (req, res) => {
  res.json({ ok: true, service: 'auth', status: 'running' });
});

app.post('/auth/register', authLimiter, async (req, res) => {
  try {
    const { email, password, name, phone } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim()) {
      return res.status(400).json({ error: 'Email and password required' });
    }
    if (password.length < PASSWORD_MIN_LENGTH || Buffer.byteLength(password, 'utf8') > 1024) {
      return res.status(400).json({ error: 'Password must be at least 12 characters and no more than 1024 bytes' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const db = await getDatabase();
    const existing = await db.query('SELECT id FROM users WHERE email = ?', [normalizedEmail]);
    if (existing.length > 0) return res.status(409).json({ error: 'User already exists' });

    const userId = crypto.randomBytes(16).toString('hex');
    const passwordHash = await hashPassword(password);
    await db.run(
      'INSERT INTO users (id, email, password_hash, name, phone, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [userId, normalizedEmail, passwordHash, name || '', phone || '', 'citizen', Date.now(), Date.now()]
    );
    await db.logAudit(userId, 'USER_REGISTERED', 'user', userId, { email: normalizedEmail });
    res.status(201).json({ ok: true, userId });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/auth/login', authLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim()) {
      return res.status(400).json({ error: 'Email and password required' });
    }
    if (Buffer.byteLength(password, 'utf8') > 1024) {
      return res.status(400).json({ error: 'Password must be no more than 1024 bytes' });
    }

    const db = await getDatabase();
    const users = await db.query(
      'SELECT * FROM users WHERE email = ?',
      [email.trim().toLowerCase()]
    );
    if (users.length === 0 || !(await verifyPassword(password, users[0].password_hash))) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = users[0];
    const sessionId = generateToken();
    const expiresAt = Date.now() + SESSION_TIMEOUT;
    await db.run(
      'INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
      [sessionId, user.id, expiresAt, Date.now()]
    );
    await db.logAudit(user.id, 'USER_LOGIN', 'session', sessionId, {});
    res.json({
      ok: true,
      sessionId,
      user: { id: user.id, email: user.email, name: user.name, role: user.role }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/auth/logout', authenticate, async (req, res) => {
  try {
    const sessionId = req.headers['x-session-id'];
    const db = await getDatabase();
    await db.run('DELETE FROM sessions WHERE id = ?', [sessionId]);
    await db.logAudit(req.userId, 'USER_LOGOUT', 'session', sessionId, {});
    res.json({ ok: true });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Password reset stays disabled until a verified email-delivery flow is configured.
// Never generate a reset token and print it to application logs.
app.post('/auth/reset-password/request', (req, res) => {
  res.status(503).json({ error: 'Password reset is not configured for this deployment' });
});
app.post('/auth/reset-password/confirm', (req, res) => {
  res.status(503).json({ error: 'Password reset is not configured for this deployment' });
});

app.post('/auth/change-password', authenticate, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      return res.status(400).json({ error: 'Current and new password required' });
    }
    if (newPassword.length < PASSWORD_MIN_LENGTH || Buffer.byteLength(newPassword, 'utf8') > 1024) {
      return res.status(400).json({ error: 'New password must be at least 12 characters and no more than 1024 bytes' });
    }

    const db = await getDatabase();
    const users = await db.query('SELECT password_hash FROM users WHERE id = ?', [req.userId]);
    if (users.length === 0 || !(await verifyPassword(currentPassword, users[0].password_hash))) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const passwordHash = await hashPassword(newPassword);
    await db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
      passwordHash, Date.now(), req.userId
    ]);
    await db.run('DELETE FROM sessions WHERE user_id = ?', [req.userId]);
    await db.logAudit(req.userId, 'PASSWORD_CHANGED', 'user', req.userId, {});
    res.json({ ok: true, message: 'Password changed. Sign in again with the new password.' });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/auth/me', authenticate, async (req, res) => {
  try {
    const db = await getDatabase();
    const users = await db.query(
      'SELECT id, email, name, phone, role, department_id FROM users WHERE id = ?',
      [req.userId]
    );
    if (users.length === 0) return res.status(404).json({ error: 'User not found' });
    res.json({ ok: true, user: users[0] });
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

const isMainModule = import.meta.url === `file://${process.argv[1]}` || import.meta.url.endsWith(process.argv[1]);
if (isMainModule) {
  const port = process.env.AUTH_SERVICE_PORT || 5170;
  app.listen(port, '127.0.0.1', () => console.log(`Auth service listening on 127.0.0.1:${port}`));
}

export default app;
