/**
 * server/db.js
 * SQLite Database integration using better-sqlite3.
 * Manages normalized job applications, statuses, notes, and the Answer Bank.
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { normalizeRow } = require('./normalize');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_PATH = path.join(DATA_DIR, 'signalforge.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

// Initialize database tables
function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      site TEXT NOT NULL,
      role TEXT NOT NULL,
      company TEXT NOT NULL,
      salary TEXT,
      skills TEXT,
      jobLink TEXT,
      status TEXT DEFAULT 'applied',
      notes TEXT DEFAULT '',
      proofPath TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_apps_date ON applications(date DESC);
    CREATE INDEX IF NOT EXISTS idx_apps_site ON applications(site);
    CREATE INDEX IF NOT EXISTS idx_apps_status ON applications(status);
    CREATE INDEX IF NOT EXISTS idx_apps_company ON applications(company);

    CREATE TABLE IF NOT EXISTS answers (
      id TEXT PRIMARY KEY,
      pattern TEXT NOT NULL,
      answer TEXT NOT NULL,
      scope TEXT DEFAULT 'all',
      lastUsed TEXT
    );
  `);

  // Sync from CSV if present, otherwise seed demo portfolio records if empty
  const synced = syncFromCsv();
  if (synced === 0) {
    seedDemoDataIfEmpty();
  }
}

function parseCSVLine(text) {
  const result = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      result.push(cur);
      cur = '';
    } else {
      cur += char;
    }
  }
  result.push(cur);
  return result;
}

function syncFromCsv() {
  const csvPath = path.join(ROOT_DIR, 'applications.csv');
  if (!fs.existsSync(csvPath)) return 0;

  try {
    const raw = fs.readFileSync(csvPath, 'utf8');
    const lines = raw.split(/\r?\n/).filter(l => l.trim().length > 0);
    if (lines.length <= 1) return 0;

    const headers = parseCSVLine(lines[0]).map(h => h.trim());
    const insertStmt = db.prepare(`
      INSERT OR IGNORE INTO applications (
        id, date, site, role, company, salary, skills, jobLink, status, notes, proofPath
      ) VALUES (
        @id, @date, @site, @role, @company, @salary, @skills, @jobLink, @status, @notes, @proofPath
      )
    `);

    const insertMany = db.transaction((rows) => {
      let count = 0;
      for (const row of rows) {
        insertStmt.run(row);
        count++;
      }
      return count;
    });

    const rowsToInsert = [];
    for (let i = 1; i < lines.length; i++) {
      const values = parseCSVLine(lines[i]);
      if (values.length < headers.length) continue;
      const rawObj = {};
      headers.forEach((h, idx) => {
        rawObj[h] = (values[idx] || '').trim();
      });
      const norm = normalizeRow(rawObj, i);
      rowsToInsert.push(norm);
    }

    return insertMany(rowsToInsert);
  } catch (err) {
    console.error('Error importing CSV to SQLite:', err.message);
    return 0;
  }
}

function seedDemoDataIfEmpty() {
  try {
    const count = db.prepare('SELECT COUNT(*) as count FROM applications').get().count;
    if (count > 0) return 0;

    const seedPath = path.join(DATA_DIR, 'seed-applications.json');
    if (!fs.existsSync(seedPath)) return 0;

    const raw = fs.readFileSync(seedPath, 'utf8');
    const items = JSON.parse(raw);
    const insertStmt = db.prepare(`
      INSERT OR IGNORE INTO applications (
        id, date, site, role, company, salary, skills, jobLink, status, notes, proofPath
      ) VALUES (
        @id, @date, @site, @role, @company, @salary, @skills, @jobLink, @status, @notes, @proofPath
      )
    `);

    const insertMany = db.transaction((rows) => {
      let inserted = 0;
      for (const row of rows) {
        insertStmt.run(row);
        inserted++;
      }
      return inserted;
    });

    return insertMany(items);
  } catch (err) {
    console.error('Error seeding demo applications:', err.message);
    return 0;
  }
}

// Queries
function getApplications({ site, status, search, limit = 500, offset = 0 } = {}) {
  let query = 'SELECT * FROM applications WHERE 1=1';
  const params = {};

  if (site && site !== 'all' && site !== 'ALL') {
    query += ' AND site = @site';
    params.site = site;
  }

  if (status && status !== 'all' && status !== 'ALL') {
    query += ' AND status = @status';
    params.status = status;
  }

  if (search) {
    query += ' AND (role LIKE @search OR company LIKE @search OR skills LIKE @search)';
    params.search = `%${search}%`;
  }

  query += ' ORDER BY date DESC LIMIT @limit OFFSET @offset';
  params.limit = limit;
  params.offset = offset;

  const rows = db.prepare(query).all(params);
  const countRow = db.prepare('SELECT COUNT(*) as count FROM applications').get();

  return {
    total: countRow.count,
    applications: rows,
  };
}

function addApplication(appData) {
  const norm = normalizeRow(appData);
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO applications (
      id, date, site, role, company, salary, skills, jobLink, status, notes, proofPath
    ) VALUES (
      @id, @date, @site, @role, @company, @salary, @skills, @jobLink, @status, @notes, @proofPath
    )
  `);
  stmt.run(norm);
  return norm;
}

function updateApplication(id, updates = {}) {
  const allowed = ['status', 'notes', 'salary', 'role', 'company'];
  const setClauses = [];
  const params = { id };

  for (const key of allowed) {
    if (updates[key] !== undefined) {
      setClauses.push(`${key} = @${key}`);
      params[key] = updates[key];
    }
  }

  if (setClauses.length === 0) return false;

  const sql = `UPDATE applications SET ${setClauses.join(', ')} WHERE id = @id`;
  const info = db.prepare(sql).run(params);
  return info.changes > 0;
}

function getStats() {
  const total = db.prepare('SELECT COUNT(*) as count FROM applications').get().count;
  const bySite = db.prepare('SELECT site, COUNT(*) as count FROM applications GROUP BY site').all();
  const byStatus = db.prepare('SELECT status, COUNT(*) as count FROM applications GROUP BY status').all();
  
  const statusMap = {};
  for (const s of byStatus) {
    statusMap[s.status] = s.count;
  }

  // Response rate calculation (OA, Interview, Offer vs total applications)
  const oas = statusMap['oa_received'] || statusMap['oa'] || 0;
  const interviews = statusMap['interview'] || statusMap['interviewing'] || 0;
  const offers = statusMap['offer'] || statusMap['accepted'] || 0;
  const responses = oas + interviews + offers;
  const responseRate = total > 0 ? Math.round((responses / total) * 100) : 0;
  const interviewRate = total > 0 ? Math.round(((interviews + offers) / total) * 100) : 0;
  const offerRate = total > 0 ? Math.round((offers / total) * 100) : 0;

  // Count today's applications
  const today = new Date().toISOString().slice(0, 10);
  const todayCount = db.prepare("SELECT COUNT(*) as count FROM applications WHERE date LIKE @todayPattern").get({
    todayPattern: `${today}%`,
  }).count;

  return {
    total,
    today: todayCount,
    bySite,
    byStatus,
    metrics: {
      responseRate,
      interviewRate,
      offerRate,
      activePipelines: oas + interviews,
      offers,
      funnel: {
        applied: total,
        oa: oas,
        interview: interviews,
        offer: offers,
      },
    },
  };
}

// Answer Bank Methods
function getAnswers() {
  return db.prepare('SELECT * FROM answers ORDER BY lastUsed DESC').all();
}

function saveAnswer({ pattern, answer, scope = 'all' }) {
  const id = `ans_${Buffer.from(pattern + '_' + scope).toString('base64url').slice(0, 16)}`;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO answers (id, pattern, answer, scope, lastUsed)
    VALUES (@id, @pattern, @answer, @scope, @lastUsed)
    ON CONFLICT(id) DO UPDATE SET
      answer = @answer,
      lastUsed = @lastUsed
  `).run({ id, pattern, answer, scope, lastUsed: now });
  return { id, pattern, answer, scope, lastUsed: now };
}

function findAnswer(questionText) {
  const rules = getAnswers();
  for (const rule of rules) {
    try {
      const reg = new RegExp(rule.pattern, 'i');
      if (reg.test(questionText)) {
        db.prepare('UPDATE answers SET lastUsed = @now WHERE id = @id').run({
          now: new Date().toISOString(),
          id: rule.id,
        });
        return rule.answer;
      }
    } catch {}
  }
  return null;
}

initDb();

module.exports = {
  db,
  initDb,
  syncFromCsv,
  seedDemoDataIfEmpty,
  getApplications,
  addApplication,
  updateApplication,
  getStats,
  getAnswers,
  saveAnswer,
  findAnswer,
};
