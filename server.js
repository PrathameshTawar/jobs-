const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, exec } = require('child_process');
const url = require('url');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const APP_DIR = __dirname;
const LOG_FILES = {
  naukriRefresh: path.join(APP_DIR, 'naukri-refresh.log'),
  naukriApply: path.join(APP_DIR, 'naukri-auto-apply.log'),
  linkedinApply: path.join(APP_DIR, 'linkedin-auto-apply.log'),
};

// Global state for running automation process
let currentProcess = null;
let currentTaskInfo = null;
const sseClients = new Set();

const {
  getApplications,
  addApplication,
  updateApplication,
  getStats,
  getAnswers,
  saveAnswer,
  findAnswer,
} = require('./server/db');

const { rankJobs, scoreJob } = require('./server/matcher');
const { CV } = require('./bots/config');

const ALLOWED_SCRIPTS = new Set([
  'naukri-profile-refresh.js',
  'naukri-auto-apply.js',
  'linkedin-auto-apply.js',
  'indeed-auto-apply.js',
  'wellfound-auto-apply.js',
  'target-companies-apply.js',
  'jobbie-auto-apply.js',
  'relocate-auto-apply.js',
  'dice-auto-apply.js',
  'rezifi-auto-apply.js',
  'apply-all.js',
  '__fixtures__/fake-bot.js',
  'fake-bot.js',
]);

let logHistory = [];

function broadcastSSE(data) {
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  if (data.type === 'log') {
    logHistory.push(data);
    if (logHistory.length > 1000) logHistory.shift();
  }
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch (e) {
      sseClients.delete(client);
    }
  }
}

// MIME Types
const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

// Helper: Parse CSV
function parseCSV(content) {
  if (!content) return [];
  const lines = content.split(/\r?\n/).filter(line => line.trim().length > 0);
  if (lines.length === 0) return [];

  const parseLine = (text) => {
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
  };

  const headers = parseLine(lines[0]).map(h => h.trim());
  const records = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseLine(lines[i]);
    if (values.length < headers.length) continue;
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = (values[idx] || '').trim();
    });
    records.push(row);
  }
  return records;
}

// Helper: Read Env
function readEnvFile() {
  const envPath = path.join(APP_DIR, '.env');
  if (!fs.existsSync(envPath)) return {};
  const raw = fs.readFileSync(envPath, 'utf8');
  const envObj = {};
  for (const line of raw.replace(/^﻿/, '').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    envObj[m[1]] = v;
  }
  return envObj;
}

// Helper: Write Env
function writeEnvFile(envData) {
  const envPath = path.join(APP_DIR, '.env');
  let content = '';
  // Check if .env.example exists to keep descriptions/order if possible
  const examplePath = path.join(APP_DIR, '.env.example');
  let keysWritten = new Set();

  if (fs.existsSync(examplePath)) {
    const exampleLines = fs.readFileSync(examplePath, 'utf8').split(/\r?\n/);
    for (const line of exampleLines) {
      if (!line.trim() || line.trim().startsWith('#')) {
        content += line + '\n';
        continue;
      }
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
      if (m) {
        const k = m[1];
        keysWritten.add(k);
        const val = envData[k] !== undefined ? envData[k] : '';
        content += `${k}="${val}"\n`;
      } else {
        content += line + '\n';
      }
    }
  }

  // Write remaining keys not in example
  for (const [k, v] of Object.entries(envData)) {
    if (!keysWritten.has(k)) {
      content += `${k}="${v}"\n`;
    }
  }

  fs.writeFileSync(envPath, content, 'utf8');
}

const SENSITIVE_KEY_REGEX = /PASSWORD|KEY|SECRET/i;

function getMaskedEnv() {
  const envObj = readEnvFile();
  const safeObj = {};
  for (const [k, v] of Object.entries(envObj)) {
    if (SENSITIVE_KEY_REGEX.test(k)) {
      safeObj[k] = '';
      safeObj[`${k}_SET`] = Boolean(v && String(v).trim().length > 0);
    } else {
      safeObj[k] = v;
    }
  }
  return safeObj;
}

function writeSafeEnvFile(incomingData) {
  const existingEnv = readEnvFile();
  const merged = { ...existingEnv };

  for (const [k, v] of Object.entries(incomingData)) {
    if (SENSITIVE_KEY_REGEX.test(k)) {
      if (!v || v === '••••••••' || v === '********' || v === '[MASKED]' || (typeof v === 'object' && v.set)) {
        continue;
      }
    }
    merged[k] = v;
  }

  writeEnvFile(merged);
}

// Check Windows Task Scheduler Status
function getTaskSchedulerStatus(callback) {
  if (process.platform !== 'win32') {
    return callback(null, { registered: false, note: 'Not running on Windows' });
  }
  exec('schtasks /Query /TN "NaukriProfileRefresh" /FO LIST', (err, stdout) => {
    if (err || !stdout.includes('TaskName')) {
      return callback(null, { registered: false });
    }
    const statusMatch = stdout.match(/Status:\s+(.*)/i);
    const lastRunMatch = stdout.match(/Last Run Time:\s+(.*)/i);
    const nextRunMatch = stdout.match(/Next Run Time:\s+(.*)/i);
    callback(null, {
      registered: true,
      status: statusMatch ? statusMatch[1].trim() : 'Unknown',
      lastRun: lastRunMatch ? lastRunMatch[1].trim() : 'N/A',
      nextRun: nextRunMatch ? nextRunMatch[1].trim() : 'N/A',
    });
  });
}

// HTTP Server Request Handler
const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = parsedUrl.pathname;
  const query = Object.fromEntries(parsedUrl.searchParams.entries());

  // Host and Origin validation to block cross-site and DNS rebinding attacks
  const host = req.headers.host || '';
  const origin = req.headers.origin || '';
  const secFetchSite = req.headers['sec-fetch-site'] || '';

  const isValidHost = /^127\.0\.0\.1(:\d+)?$/.test(host) || /^localhost(:\d+)?$/.test(host);
  if (!isValidHost) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Forbidden: Invalid Host header' }));
    return;
  }

  if (origin) {
    const isLocalOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    if (!isLocalOrigin) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden: Cross-origin request rejected' }));
      return;
    }
  }

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && secFetchSite === 'cross-site') {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Forbidden: Cross-site request rejected' }));
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // --- API ENDPOINTS ---

  // SSE Stream
  if (pathname === '/api/stream-logs') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    sseClients.add(res);

    // Send history
    res.write(`data: ${JSON.stringify({ type: 'history', logs: logHistory })}\n\n`);

    // Send current status
    res.write(`data: ${JSON.stringify({ type: 'status', isRunning: !!currentProcess, task: currentTaskInfo })}\n\n`);

    req.on('close', () => {
      sseClients.delete(res);
    });
    return;
  }

  // GET System Overview / Status
  if (pathname === '/api/status' && req.method === 'GET') {
    getTaskSchedulerStatus((err, schedulerInfo) => {
      // Check last refresh log
      let lastRefresh = 'Never';
      if (fs.existsSync(LOG_FILES.naukriRefresh)) {
        try {
          const lines = fs.readFileSync(LOG_FILES.naukriRefresh, 'utf8').trim().split('\n');
          if (lines.length > 0) lastRefresh = lines[lines.length - 1];
        } catch {}
      }

      const envObj = readEnvFile();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'online',
        isRunning: !!currentProcess,
        currentTask: currentTaskInfo,
        scheduler: schedulerInfo,
        lastRefresh,
        envLoaded: Object.keys(envObj).length > 0,
        googleEmail: envObj.GOOGLE_EMAIL || envObj.NAUKRI_EMAIL || 'Not Set',
      }));
    });
    return;
  }

  // GET Applications (Normalized SQLite records)
  if (pathname === '/api/applications' && req.method === 'GET') {
    const appsData = getApplications(query);
    const appsDir = path.join(APP_DIR, 'applications');
    let detailedCount = 0;
    if (fs.existsSync(appsDir)) {
      try {
        detailedCount = fs.readdirSync(appsDir).filter(f => f.endsWith('.png') || f.endsWith('.json')).length;
      } catch {}
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      total: appsData.total,
      detailedCount,
      applications: appsData.applications,
    }));
    return;
  }

  // PATCH / POST Application Status / Notes
  if (pathname.startsWith('/api/applications') && (req.method === 'PATCH' || (req.method === 'POST' && pathname.includes('update')))) {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const appId = payload.id || query.id || pathname.split('/').pop().replace('update', '').replace(/^\/+/, '');
        const success = updateApplication(appId, payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // GET Platform Daily Caps & Statistics
  if (pathname === '/api/caps' && req.method === 'GET') {
    const stats = getStats();
    const caps = {
      Naukri: { cap: 25, applied: 0 },
      LinkedIn: { cap: 15, applied: 0 },
      Indeed: { cap: 20, applied: 0 },
      Wellfound: { cap: 20, applied: 0 },
      Other: { cap: 20, applied: 0 },
    };
    for (const item of stats.bySite) {
      if (caps[item.site]) {
        caps[item.site].applied = item.count;
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ total: stats.total, today: stats.today, caps, byStatus: stats.byStatus, metrics: stats.metrics }));
    return;
  }

  // GET Real-Time Response-Rate Analytics & Pipeline Funnel
  if (pathname === '/api/analytics' && req.method === 'GET') {
    const stats = getStats();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(stats));
    return;
  }

  // GET Sample Ranked Opportunities
  if (pathname === '/api/jobs/sample' && req.method === 'GET') {
    const sampleJobs = [
      {
        title: 'Full Stack Engineer Intern',
        company: 'Stripe',
        location: 'Remote',
        salary: '₹45,000 / month',
        skills: 'React, Node.js, TypeScript, SQL',
        description: 'Join our developer platform team to build scalable payment APIs and developer dashboards with React and TypeScript.',
        jobLink: 'https://stripe.com/jobs',
      },
      {
        title: 'Software Engineer Intern',
        company: 'Razorpay',
        location: 'Bangalore / Hybrid',
        salary: '₹50,000 / month',
        skills: 'Python, FastAPI, PostgreSQL, Docker',
        description: 'Designing high-throughput microservices using Python, FastAPI, and PostgreSQL.',
        jobLink: 'https://razorpay.com/jobs',
      },
      {
        title: 'Frontend Developer Intern',
        company: 'Postman',
        location: 'Pune / Remote',
        salary: '₹40,000 / month',
        skills: 'React, Next.js, Redux, TypeScript',
        description: 'Building world-class collaborative API client experiences using React and TypeScript.',
        jobLink: 'https://postman.com/jobs',
      },
      {
        title: 'Backend Engineer Intern',
        company: 'Swiggy',
        location: 'Bangalore',
        salary: '₹40,000 / month',
        skills: 'Go, Python, Docker, Kubernetes',
        description: 'Scaling logistics and dispatch algorithms with distributed Go and Python services.',
        jobLink: 'https://swiggy.com/jobs',
      },
      {
        title: 'Unpaid Web Development Intern',
        company: 'UnQue Studio',
        location: 'Remote',
        salary: 'Unpaid / Certificate Only',
        skills: 'HTML, CSS, JS',
        description: 'Unpaid 3 month internship for college students. Certificate upon completion.',
        jobLink: 'https://example.com/unpaid',
      },
    ];

    const ranked = rankJobs(sampleJobs, CV);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ count: ranked.length, jobs: ranked }));
    return;
  }

  // POST Rank Custom Job Postings
  if (pathname === '/api/jobs/rank' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const jobList = Array.isArray(payload.jobs) ? payload.jobs : (payload.job ? [payload.job] : []);
        const ranked = rankJobs(jobList, CV);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ count: ranked.length, jobs: ranked }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // GET Answer Bank Rules
  if (pathname === '/api/answers' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getAnswers()));
    return;
  }

  // POST Answer Bank Rule
  if (pathname === '/api/answers' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { pattern, answer, scope } = JSON.parse(body);
        if (!pattern || !answer) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'pattern and answer are required' }));
          return;
        }
        const saved = saveAnswer({ pattern, answer, scope });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, answer: saved }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // POST Deliver Answer to Waiting Bot via stdin
  if (pathname === '/api/answer' && req.method === 'POST') {
    if (!currentProcess || !currentProcess.stdin || currentProcess.stdin.destroyed) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No automation task is currently waiting for input.' }));
      return;
    }

    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { id, text, remember, question } = JSON.parse(body);
        if (!id) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Missing question id.' }));
          return;
        }

        const safeText = typeof text === 'string' ? text.trim() : '';
        currentProcess.stdin.write(`@@ANSWER ${JSON.stringify({ id, text: safeText })}\n`);
        broadcastSSE({ type: 'log', level: 'info', text: `📥 Delivered UI answer for question [${id}]: "${safeText}"` });

        if (remember && question && safeText) {
          saveAnswer({ pattern: question, answer: safeText });
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // GET Target Companies
  if (pathname === '/api/target-companies' && req.method === 'GET') {
    const jsonPath = path.join(APP_DIR, 'target-companies.json');
    let companies = [];
    if (fs.existsSync(jsonPath)) {
      try {
        companies = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      } catch {}
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ count: companies.length, companies }));
    return;
  }

  // POST Target Companies (Add / Delete / Replace)
  if (pathname === '/api/target-companies' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const jsonPath = path.join(APP_DIR, 'target-companies.json');

        if (Array.isArray(payload.companies)) {
          fs.writeFileSync(jsonPath, JSON.stringify(payload.companies, null, 2), 'utf8');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, count: payload.companies.length }));
        } else {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'companies must be an array' }));
        }
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // GET Env Config (Masked - write-only credentials)
  if (pathname === '/api/env' && req.method === 'GET') {
    const masked = getMaskedEnv();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(masked));
    return;
  }

  // POST Env Config (Write-Safe - preserves existing secrets)
  if (pathname === '/api/env' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        writeSafeEnvFile(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // GET Log file contents
  if (pathname === '/api/logs' && req.method === 'GET') {
    const logType = query.file || 'refresh';
    let targetPath = LOG_FILES.naukriRefresh;
    if (logType === 'naukri-apply') targetPath = LOG_FILES.naukriApply;
    if (logType === 'linkedin-apply') targetPath = LOG_FILES.linkedinApply;

    let content = 'Log file empty or not found.';
    if (fs.existsSync(targetPath)) {
      try {
        content = fs.readFileSync(targetPath, 'utf8');
      } catch {}
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ file: logType, content }));
    return;
  }

  // POST Run Task (Spawn Automation Script)
  if (pathname === '/api/run-task' && req.method === 'POST') {
    if (currentProcess) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Another automation task is already running!' }));
      return;
    }

    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { script, args = [], taskName = 'Automation Run' } =
          JSON.parse(body);

        if (
          typeof script !== 'string' ||
          !ALLOWED_SCRIPTS.has(script) ||
          !Array.isArray(args) ||
          args.length > 12 ||
          !args.every(
            arg => typeof arg === 'string' && arg.length <= 100
          )
        ) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid script or arguments.' }));
          return;
        }

        let scriptPath = path.join(APP_DIR, 'bots', script);
        if (!fs.existsSync(scriptPath)) {
          scriptPath = path.join(APP_DIR, script);
        }

        if (!fs.existsSync(scriptPath)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Script file ${script} does not exist.` }));
          return;
        }

        // Safety default: If neither --live nor --dry-run is supplied, enforce --dry-run
        const finalArgs = Array.isArray(args) ? [...args] : [];
        if (!finalArgs.includes('--live') && !finalArgs.includes('--dry-run') && !finalArgs.includes('login')) {
          finalArgs.push('--dry-run');
        }

        logHistory = []; // Reset log history for new run
        currentTaskInfo = { taskName, script, args: finalArgs, startTime: new Date().toISOString() };

        broadcastSSE({ type: 'status', isRunning: true, task: currentTaskInfo });
        broadcastSSE({ type: 'log', level: 'info', text: `[START] Task: ${taskName} (node ${script} ${finalArgs.join(' ')})` });

        const child = spawn('node', [scriptPath, ...finalArgs], {
          cwd: APP_DIR,
          env: { ...process.env, FORCE_COLOR: '1' }
        });

        currentProcess = child;

        let stdoutBuf = '';
        child.stdout.on('data', (data) => {
          stdoutBuf += data.toString();
          const lines = stdoutBuf.split(/\r?\n/);
          stdoutBuf = lines.pop(); // keep partial line tail

          for (const line of lines) {
            if (line.startsWith('@@QUESTION ')) {
              try {
                const qData = JSON.parse(line.slice(11).trim());
                if (qData && typeof qData.id === 'string' && typeof qData.question === 'string') {
                  broadcastSSE({ type: 'question', ...qData });
                  continue;
                }
              } catch (e) {}
            }
            broadcastSSE({ type: 'log', level: 'stdout', text: line });
          }
        });

        let stderrBuf = '';
        child.stderr.on('data', (data) => {
          stderrBuf += data.toString();
          const lines = stderrBuf.split(/\r?\n/);
          stderrBuf = lines.pop();
          for (const line of lines) {
            broadcastSSE({ type: 'log', level: 'stderr', text: line });
          }
        });

        child.on('close', (code) => {
          const level = code === 0 ? 'success' : 'error';
          broadcastSSE({ type: 'log', level, text: `[EXIT] Task completed with code ${code}` });
          currentProcess = null;
          currentTaskInfo = null;
          broadcastSSE({ type: 'status', isRunning: false, task: null });
        });

        child.on('error', (err) => {
          broadcastSSE({ type: 'log', level: 'error', text: `[ERROR] Process error: ${err.message}` });
          currentProcess = null;
          currentTaskInfo = null;
          broadcastSSE({ type: 'status', isRunning: false, task: null });
        });

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, pid: child.pid }));

      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // POST Stop Task
  if (pathname === '/api/stop-task' && req.method === 'POST') {
    if (!currentProcess) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No automation task is currently running.' }));
      return;
    }

    try {
      if (process.platform === 'win32') {
        exec(`taskkill /pid ${currentProcess.pid} /T /F`);
      } else {
        currentProcess.kill('SIGTERM');
      }
      broadcastSSE({ type: 'log', level: 'warn', text: '🛑 User requested task termination.' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // POST Scheduler Command
  if (pathname === '/api/scheduler' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { action } = JSON.parse(body); // 'register', 'remove', 'run-now'
        if (process.platform !== 'win32') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Task Scheduler is only supported on Windows.' }));
          return;
        }

        let cmd = '';
        if (action === 'register') {
          cmd = `powershell -ExecutionPolicy Bypass -File "${path.join(APP_DIR, 'setup-task.ps1')}"`;
        } else if (action === 'remove') {
          cmd = `powershell -ExecutionPolicy Bypass -File "${path.join(APP_DIR, 'setup-task.ps1')}" -Remove`;
        } else if (action === 'run-now') {
          cmd = `powershell -Command "Start-ScheduledTask -TaskName 'NaukriProfileRefresh'"`;
        }

        exec(cmd, (err, stdout, stderr) => {
          if (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: stderr || err.message }));
          } else {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, message: stdout.trim() }));
          }
        });
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // --- STATIC FILES SERVING ---
  const relativePath =
    pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');

  const filePath = path.resolve(PUBLIC_DIR, relativePath);
  const relative = path.relative(PUBLIC_DIR, filePath);

  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(filePath).pipe(res);
  });
});

let currentPort = parseInt(PORT, 10) || 3000;

function listenOnPort(p, callback) {
  server.listen(p, '127.0.0.1', () => {
    const urlStr = `http://localhost:${p}`;
    console.log(`\n======================================================`);
    console.log(`[SERVER] SignalForge Dashboard Running`);
    console.log(`[URL]    ${urlStr}`);
    console.log(`======================================================\n`);

    if (process.platform === 'win32' && !process.env.TESTING && !process.env.NO_BROWSER_OPEN) {
      exec(`start ${urlStr}`);
    }
    if (typeof callback === 'function') callback();
  });
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    currentPort++;
    console.warn(`Port in use. Trying port ${currentPort}...`);
    setTimeout(() => listenOnPort(currentPort), 100);
  } else {
    console.error('Server error:', err);
  }
});

if (require.main === module) {
  listenOnPort(currentPort);
}

module.exports = {
  server,
  listenOnPort,
};


