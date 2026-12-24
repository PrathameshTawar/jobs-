/**
 * Jobbie.io Interviews & Jobs Auto-Apply Script
 * Scans https://jobbie.io/interviews/jobs for matching roles, fills application
 * or interview booking forms using verified CV facts, and records proofs.
 *
 * Usage:
 *   node bots/jobbie-auto-apply.js login             # Log in & save session to .jobbie-chrome-profile
 *   node bots/jobbie-auto-apply.js                   # Live/headless run
 *   node bots/jobbie-auto-apply.js --visible         # Watch mode: visible Chrome browser
 *   node bots/jobbie-auto-apply.js --dry-run         # Dry run (pre-fill without submitting)
 */

const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const { CV, CREDS, headless: envHeadless, browserChannel: envChannel, searchKeywords } = require('./config');
const { sendApplicationEmail, sendSummaryEmail } = require('./mailer');
const { pace, isUnpaid } = require('./pace');
const { fillForm } = require('./form-filler');

const ROOT_DIR = path.resolve(__dirname, '..');
const PROFILE_DIR = path.join(ROOT_DIR, '.jobbie-chrome-profile');
const APPLICATIONS_DIR = path.join(ROOT_DIR, 'applications');
const CSV_FILE = path.join(ROOT_DIR, 'applications.csv');
const EXTERNAL_CSV = path.join(ROOT_DIR, 'external-applications.csv');
const STATE_FILE = path.join(ROOT_DIR, 'apply-state-jobbie.json');
const LOG_FILE = path.join(ROOT_DIR, 'jobbie-auto-apply.log');

const TARGET_URL = 'https://jobbie.io/interviews/jobs';
const ARGS = process.argv.slice(2);
const IS_LOGIN_MODE = ARGS.includes('login');
const IS_DRY_RUN = ARGS.includes('--dry-run');
const IS_VISIBLE = ARGS.includes('--visible') || ARGS.includes('watch') || ARGS.includes('--watch') || IS_LOGIN_MODE;
const DAILY_CAP = 40;

if (!fs.existsSync(APPLICATIONS_DIR)) {
  fs.mkdirSync(APPLICATIONS_DIR, { recursive: true });
}

const log = (msg) => {
  const line = `[${new Date().toLocaleString()}] ${msg}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {}
};

function getTodayCount() {
  const today = new Date().toISOString().split('T')[0];
  if (!fs.existsSync(STATE_FILE)) return { date: today, count: 0 };
  try {
    const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (data.date === today) return data;
  } catch {}
  return { date: today, count: 0 };
}

function incrementTodayCount() {
  const state = getTodayCount();
  state.count += 1;
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  return state.count;
}

function loadAppliedLinks() {
  const seen = new Set();
  for (const file of [CSV_FILE, EXTERNAL_CSV]) {
    if (!fs.existsSync(file)) continue;
    try {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(/https?:\/\/[^",\s]+/g);
        if (m) m.forEach((u) => seen.add(u.trim()));
      }
    } catch {}
  }
  return seen;
}

function appendToCsv(role, company, salary, skills, jobLink) {
  const date = new Date().toISOString();
  const line = `"${date}","Jobbie.io","${(role || '').replace(/"/g, '""')}","${(company || '').replace(/"/g, '""')}","${salary}","${skills}","${jobLink}"\n`;
  if (!fs.existsSync(CSV_FILE)) {
    fs.writeFileSync(CSV_FILE, 'Date,Site,Role,Company,Salary,Skills,JobLink\n');
  }
  fs.appendFileSync(CSV_FILE, line);
}

function appendToExternalCsv(role, company, jobLink) {
  const date = new Date().toISOString();
  const line = `"${date}","Jobbie.io","${(role || '').replace(/"/g, '""')}","${(company || '').replace(/"/g, '""')}","${jobLink}"\n`;
  if (!fs.existsSync(EXTERNAL_CSV)) {
    fs.writeFileSync(EXTERNAL_CSV, 'Date,Platform,Role,Company,JobLink\n');
  }
  fs.appendFileSync(EXTERNAL_CSV, line);
}

async function launchBrowser() {
  const isHeadless = envHeadless && !IS_VISIBLE;
  const launchOptions = {
    headless: isHeadless,
    viewport: IS_VISIBLE ? null : { width: 1440, height: 900 },
    args: [
      '--disable-blink-features=AutomationControlled',
      ...(IS_VISIBLE ? ['--start-maximized'] : []),
      ...(!isHeadless && !IS_VISIBLE ? ['--window-position=-32000,-32000'] : []),
    ],
  };

  try {
    return await chromium.launchPersistentContext(PROFILE_DIR, {
      channel: envChannel || 'chrome',
      ...launchOptions,
    });
  } catch (err) {
    return await chromium.launchPersistentContext(PROFILE_DIR, launchOptions);
  }
}

async function ensureLoggedIn(page) {
  log(`Navigating to ${TARGET_URL}...`);
  await page.goto(TARGET_URL, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(2500);

  const isSignInScreen = async () => {
    const hasEmail = await page.locator('input[type="email"], input[name*="email" i], input[placeholder*="email" i]').first().isVisible().catch(() => false);
    const hasSignInBtn = await page.locator('button:has-text("Sign in"), button[type="submit"]:has-text("Sign in")').first().isVisible().catch(() => false);
    return hasEmail && hasSignInBtn;
  };

  if (!(await isSignInScreen())) {
    log('Jobbie.io session is active.');
    return true;
  }

  log('Jobbie.io sign-in screen detected.');
  if (CREDS.jobbieEmail && CREDS.jobbiePassword) {
    log('Attempting credential sign-in from .env...');
    await page.locator('input[type="email"], input[name*="email" i], input[placeholder*="email" i]').first().fill(CREDS.jobbieEmail).catch(() => {});
    await page.locator('input[type="password"]').first().fill(CREDS.jobbiePassword).catch(() => {});
    await page.locator('button:has-text("Sign in"), button[type="submit"]').first().click().catch(() => {});
    await page.waitForTimeout(4000);
    if (!(await isSignInScreen())) {
      log('Successfully signed in to Jobbie.io!');
      return true;
    }
  }

  if (IS_LOGIN_MODE || IS_VISIBLE) {
    log('Please sign in to Jobbie.io in the browser window (waiting up to 120s)...');
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(2500);
      if (!(await isSignInScreen())) {
        log('Jobbie.io login detected and saved to profile!');
        return true;
      }
    }
  }

  log('Not logged in to Jobbie.io. Run "node bots/jobbie-auto-apply.js login" or set JOBBIE_EMAIL / JOBBIE_PASSWORD in .env.');
  return false;
}

function isSeniorRole(title) {
  return /\b(senior|sr\.?|staff|principal|lead|manager|director|vp|vice\s+president|head\s+of|chief|architect)\b/i.test(title || '');
}

function matchesKeywords(text, keywords) {
  if (!keywords || keywords.length === 0) return true;
  const lower = (text || '').toLowerCase();
  return keywords.some((kw) => {
    const tokens = kw.toLowerCase().split(/\s+/).filter((t) => t.length > 2);
    return tokens.some((t) => lower.includes(t));
  });
}

async function run() {
  log('====================================================');
  log(`Starting Jobbie.io Bot [Mode: ${IS_DRY_RUN ? 'DRY-RUN' : 'LIVE'}] [Visible: ${IS_VISIBLE}]`);
  log('====================================================');

  const ctx = await launchBrowser();
  const page = ctx.pages()[0] || (await ctx.newPage());
  const sessionApplications = [];

  try {
    const loggedIn = await ensureLoggedIn(page);
    if (!loggedIn) return;

    if (IS_LOGIN_MODE) {
      log('Login mode complete. Session saved.');
      return;
    }

    const keywords = (searchKeywords || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const appliedLinks = loadAppliedLinks();

    await page.goto(TARGET_URL, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(2500);

    // Scroll to load listings if paginated/infinite
    for (let s = 0; s < 3; s++) {
      await page.evaluate(() => window.scrollBy(0, window.innerHeight));
      await page.waitForTimeout(1000);
    }

    const jobs = await page.evaluate(() => {
      const results = [];
      const seen = new Set();
      const cards = document.querySelectorAll('article, [class*="job" i], [class*="card" i], li, tr');
      for (const card of cards) {
        const text = (card.innerText || '').trim();
        if (text.length < 25 || text.length > 2000) continue;
        const link = card.querySelector('a[href]');
        const btn = card.querySelector('button');
        const href = link ? link.href : '';
        const key = href || text.slice(0, 80);
        if (seen.has(key)) continue;
        if (!href && !btn) continue;
        seen.add(key);

        const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
        results.push({
          title: lines[0] || 'Role on Jobbie.io',
          company: lines[1] || 'Jobbie Partner',
          text,
          href,
        });
      }
      return results;
    });

    log(`Found ${jobs.length} candidate job/interview entries on Jobbie.io.`);

    for (const job of jobs) {
      const state = getTodayCount();
      if (state.count >= DAILY_CAP) {
        log(`Daily cap (${DAILY_CAP}) reached for Jobbie.io. Stopping.`);
        break;
      }

      if (isUnpaid(job.text)) {
        log(`  -> [SKIP] Unpaid/volunteer listing: "${job.title}"`);
        continue;
      }

      if (isSeniorRole(job.title)) {
        log(`  -> [SKIP] Senior/leadership role: "${job.title}"`);
        continue;
      }

      if (!matchesKeywords(job.text, keywords)) {
        continue;
      }

      const jobUrl = job.href || TARGET_URL;
      if (job.href && appliedLinks.has(job.href)) {
        log(`  -> [SKIP] Already applied: "${job.title}"`);
        continue;
      }

      log(`Evaluating: "${job.title}" at ${job.company}`);

      if (job.href) {
        const jobPage = await ctx.newPage();
        try {
          await jobPage.goto(job.href, { waitUntil: 'domcontentloaded', timeout: 45000 });
          await jobPage.waitForTimeout(2000);

          const applyBtn = jobPage.locator('button:has-text("Apply"), button:has-text("Book"), a:has-text("Apply"), a:has-text("Book Interview")').first();
          if (await applyBtn.isVisible().catch(() => false)) {
            if (!IS_DRY_RUN) {
              await applyBtn.click().catch(() => {});
              await jobPage.waitForTimeout(2000);
            }
          }

          await fillForm(jobPage, job.title, job.company, CV).catch(() => []);

          const submitBtn = jobPage.locator('button[type="submit"], button:has-text("Submit"), button:has-text("Confirm")').first();
          const hasSubmit = await submitBtn.isVisible().catch(() => false);

          const safeName = `${job.company}-${job.title}`.replace(/[^a-z0-9]/gi, '_').slice(0, 60);
          const screenshotPath = path.join(APPLICATIONS_DIR, `jobbie_${safeName}_${Date.now()}.png`);
          await jobPage.screenshot({ path: screenshotPath }).catch(() => {});

          if (IS_DRY_RUN) {
            log(`  -> [DRY-RUN] Pre-filled "${job.title}" at ${job.company} (screenshot saved).`);
          } else {
            if (hasSubmit) {
              await submitBtn.click().catch(() => {});
              await jobPage.waitForTimeout(2000);
            }
            const currentUrl = jobPage.url();
            if (!currentUrl.includes('jobbie.io')) {
              appendToExternalCsv(job.title, job.company, currentUrl);
            } else {
              appendToCsv(job.title, job.company, 'N/A', CV.skills, currentUrl);
            }
            appliedLinks.add(job.href);
            const count = incrementTodayCount();
            sessionApplications.push({ title: job.title, company: job.company, url: currentUrl });
            log(`  -> [APPLIED] "${job.title}" at ${job.company} (${count}/${DAILY_CAP} today)`);
            await sendApplicationEmail({ platform: 'Jobbie.io', jobTitle: job.title, company: job.company, jobUrl: currentUrl, screenshotPath }).catch(() => {});
            await pace(log, 'jobbie application');
          }
        } catch (err) {
          log(`  -> [WARN] Error processing "${job.title}": ${err.message}`);
        } finally {
          await jobPage.close().catch(() => {});
        }
      }
    }

    if (sessionApplications.length > 0 && !IS_DRY_RUN) {
      await sendSummaryEmail('Jobbie.io', sessionApplications).catch(() => {});
    }
    log(`Jobbie.io run finished. Total applied this session: ${sessionApplications.length}`);
  } finally {
    await ctx.close().catch(() => {});
  }
}

run().catch((err) => {
  log(`Fatal error in Jobbie.io bot: ${err.message}`);
  process.exit(1);
});
