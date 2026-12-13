import sqlite3 from 'sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DB_PATH = path.join(__dirname, 'civicindia.db');
const BACKUP_DIR = path.join(__dirname, 'backups');

if (!fs.existsSync(BACKUP_DIR)) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

class Database {
  constructor() {
    this.db = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.db = new sqlite3.Database(DB_PATH, async (err) => {
        if (err) {
          reject(err);
          return;
        }

        try {
          await this.initTables();
          resolve();
        } catch (initError) {
          this.db.close(() => reject(initError));
        }
      });
    });
  }

  run(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.db.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve({ lastID: this.lastID, changes: this.changes });
      });
    });
  }

  query(sql, params = []) {
    return new Promise((resolve, reject) => {
      this.db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  }

  async initTables() {
    // Apply schema changes sequentially before the connection becomes available.
    await this.run(`
      CREATE TABLE IF NOT EXISTS reports (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        issue_type TEXT NOT NULL,
        location TEXT NOT NULL,
        description TEXT,
        photos TEXT,
        status TEXT DEFAULT 'submitted',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);

    await this.run(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        action TEXT NOT NULL,
        resource_type TEXT,
        resource_id TEXT,
        details TEXT,
        created_at INTEGER NOT NULL
      )
    `);

    await this.run(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        name TEXT,
        phone TEXT,
        password_hash TEXT,
        role TEXT DEFAULT 'citizen',
        department_id TEXT,
        is_verified BOOLEAN DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);

    // Migrate databases created before password hashes were stored.
    const userColumns = await this.query('PRAGMA table_info(users)');
    if (!userColumns.some(column => column.name === 'password_hash')) {
      await this.run('ALTER TABLE users ADD COLUMN password_hash TEXT');
    }

    await this.run(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )
    `);

    await this.run(`
      CREATE TABLE IF NOT EXISTS service_applications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        service_type TEXT NOT NULL,
        data TEXT,
        attachments TEXT,
        status TEXT DEFAULT 'submitted',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);

    await this.run(`
      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT,
        message TEXT,
        read BOOLEAN DEFAULT 0,
        created_at INTEGER NOT NULL
      )
    `);

    await this.run(`
      CREATE TABLE IF NOT EXISTS assignments (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL,
        department_id TEXT NOT NULL,
        assigned_to TEXT,
        status TEXT DEFAULT 'assigned',
        due_date INTEGER,
        resolved_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);

    await this.run('CREATE INDEX IF NOT EXISTS idx_reports_user ON reports(user_id)');
    await this.run('CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status)');
    await this.run('CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id)');
    await this.run('CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id)');
    await this.run('CREATE INDEX IF NOT EXISTS idx_notifications_read ON notifications(read)');
  }

  async logAudit(userId, action, resourceType, resourceId, details) {
    await this.run(
      'INSERT INTO audit_logs (user_id, action, resource_type, resource_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [userId, action, resourceType, resourceId, JSON.stringify(details), Date.now()]
    );
  }

  async backup() {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(BACKUP_DIR, `backup-${timestamp}.db`);
    return new Promise((resolve, reject) => {
      fs.copyFile(DB_PATH, backupPath, (err) => {
        if (err) reject(err);
        else resolve(backupPath);
      });
    });
  }

  async cleanOldBackups() {
    const files = fs.readdirSync(BACKUP_DIR);
    const thirtyDaysAgo = Date.now() - (30 * 24 * 60 * 60 * 1000);
    for (const file of files) {
      const filePath = path.join(BACKUP_DIR, file);
      const stats = fs.statSync(filePath);
      if (stats.mtimeMs < thirtyDaysAgo) fs.unlinkSync(filePath);
    }
  }

  close() {
    return new Promise((resolve, reject) => {
      this.db.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }
}

let dbInstance = null;
let dbPromise = null;

export const getDatabase = async () => {
  if (!dbPromise) {
    dbInstance = new Database();
    dbPromise = dbInstance.connect().then(() => {
      const backupTimer = setInterval(() => {
        dbInstance.backup().catch(error => console.error('Database backup failed:', error));
        dbInstance.cleanOldBackups().catch(error => console.error('Backup cleanup failed:', error));
      }, 24 * 60 * 60 * 1000);
      backupTimer.unref?.();
      return dbInstance;
    }).catch(error => {
      dbInstance = null;
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
};

export default Database;
