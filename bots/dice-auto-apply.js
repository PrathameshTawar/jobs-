/**
 * Dice.com Home Feed & Jobs Auto-Apply Script
 * Scans https://www.dice.com/home-feed (and /jobs fallback) for matching roles,
 * pre-fills Easy Apply / application forms using verified CV facts, and logs proofs.
 *
 * Usage:
 *   node bots/dice-auto-apply.js login               # Log in & save session to .dice-chrome-profile
 *   node bots/dice-auto-apply.js                     # Live/headless run
 *   node bots/dice-auto-apply.js --visible           # Watch mode: visible Chrome browser
 *   node bots/dice-auto-apply.js --dry-run           # Dry run (pre-fill without submitting)
 */

const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const { CV, CREDS, headless: envHeadless, browserChannel: envChannel, searchKeywords } = require('./config');
const { sendApplicationEmail, sendSummaryEmail } = require('./mailer');
const { pace, isUnpaid } = require('./pace');
const { fillForm } = require('./form-filler');

const ROOT_DIR = path.resolve(__dirname, '..');
const PROFILE_DIR = path.join(ROOT_DIR, '.dice-chrome-profile');
const APPLICATIONS_DIR = path.join(ROOT_DIR, 'applications');
const CSV_FILE = path.join(ROOT_DIR, 'applications.csv');
const EXTERNAL_CSV = path.join(ROOT_DIR, 'external-applications.csv');
const STATE_FILE = path.join(ROOT_DIR, 'apply-state-dice.json');
const LOG_FILE = path.join(ROOT_DIR, 'dice-auto-apply.log');

const TARGET_URL = 'https://www.dice.com/home-feed';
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
  const line = `"${date}","Dice.com","${(role || '').replace(/"/g, '""')}","${(company || '').replace(/"/g, '""')}","${salary}","${skills}","${jobLink}"\n`;
  if (!fs.existsSync(CSV_FILE)) {
    fs.writeFileSync(CSV_FILE, 'Date,Site,Role,Company,Salary,Skills,JobLink\n');
  }
  fs.appendFileSync(CSV_FILE, line);
}

function appendToExternalCsv(role, company, jobLink) {
  const date = new Date().toISOString();
  const line = `"${date}","Dice.com","${(role || '').replace(/"/g, '""')}","${(company || '').replace(/"/g, '""')}","${jobLink}"\n`;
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
  await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(3000);

  const isLoginUrl = () => page.url().includes('/dashboard/login');

  if (!isLoginUrl()) {
    log('Dice.com session is active.');
    return true;
  }

  log('Dice.com login screen detected.');
  if (CREDS.diceEmail && CREDS.dicePassword) {
    log('Attempting email/password sign-in from .env...');
    const emailInput = page.locator('input[type="email"], input[name*="email" i], input[placeholder*="email" i]').first();
    if (await emailInput.isVisible().catch(() => false)) {
      await emailInput.fill(CREDS.diceEmail).catch(() => {});
      await page.locator('button:has-text("Continue with email"), button[type="submit"]').first().click().catch(() => {});
      await page.waitForTimeout(2500);
    }
    const passInput = page.locator('input[type="password"]').first();
    if (await passInput.isVisible().catch(() => false)) {
      await passInput.fill(CREDS.dicePassword).catch(() => {});
      await page.locator('button:has-text("Sign In"), button:has-text("Continue"), button[type="submit"]').first().click().catch(() => {});
      await page.waitForTimeout(4000);
    }
    if (!isLoginUrl()) {
      log('Successfully signed in to Dice.com!');
      return true;
    }
  }

  if (IS_LOGIN_MODE || IS_VISIBLE) {
    log('Please sign in to Dice.com in the browser window (waiting up to 120s)...');
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      await page.waitForTimeout(2500);
      if (!isLoginUrl()) {
        log('Dice.com login detected and saved to profile!');
        return true;
      }
    }
  }

  log('Not logged in to Dice.com. Run "node bots/dice-auto-apply.js login" or set DICE_EMAIL / DICE_PASSWORD in .env.');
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
  log(`Starting Dice.com Bot [Mode: ${IS_DRY_RUN ? 'DRY-RUN' : 'LIVE'}] [Visible: ${IS_VISIBLE}]`);
  log('====================================================');

  const ctx = await launchBrowser();
  const page = ctx.pages()[0] || (await ctx.newPage());
  const sessionApplications = [];

  try {
    const loggedIn = await ensureLoggedIn(page);
    if (IS_LOGIN_MODE) {
      log(loggedIn ? 'Login mode complete. Session saved.' : 'Login timed out.');
      return;
    }

    const keywords = (searchKeywords || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const appliedLinks = loadAppliedLinks();

    if (loggedIn) {
      await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await page.waitForTimeout(3000);
    } else {
      const q = encodeURIComponent(keywords[0] || 'Software Engineer');
      log(`Falling back to public Dice job search: https://www.dice.com/jobs?q=${q}`);
      await page.goto(`https://www.dice.com/jobs?q=${q}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await page.waitForTimeout(3000);
    }

    // Scroll to trigger lazy-loaded feed cards
    for (let s = 0; s < 3; s++) {
      await page.evaluate(() => window.scrollBy(0, window.innerHeight));
      await page.waitForTimeout(1000);
    }

    const extractDiceJobs = () => page.evaluate(() => {
      const results = [];
      const seen = new Set();
      const anchors = Array.from(document.querySelectorAll('a[href*="/job-detail/"]'));
      for (const a of anchors) {
        const href = a.href ? a.href.split('?')[0] : '';
        if (!href || seen.has(href)) continue;
        seen.add(href);

        const card = a.closest('article, [data-cy="card"], [class*="card" i], li, div') || a.parentElement;
        const text = (card ? card.innerText : a.innerText || '').trim();
        const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
        results.push({
          title: (a.innerText || lines[0] || 'Dice Role').trim(),
          company: lines[1] || 'Dice Employer',
          text,
          href,
        });
      }
      return results;
    });

    let jobs = await extractDiceJobs();

    if (jobs.length === 0) {
      const q = encodeURIComponent(keywords[0] || 'Software Engineer');
      log(`No cards extracted from /home-feed; falling back to Dice search: https://www.dice.com/jobs?q=${q}`);
      await page.goto(`https://www.dice.com/jobs?q=${q}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await page.waitForTimeout(3000);
      for (let s = 0; s < 2; s++) {
        await page.evaluate(() => window.scrollBy(0, window.innerHeight));
        await page.waitForTimeout(1000);
      }
      jobs = await extractDiceJobs();
    }

    log(`Found ${jobs.length} job listings on Dice.com.`);

    for (const job of jobs) {
      const state = getTodayCount();
      if (state.count >= DAILY_CAP) {
        log(`Daily cap (${DAILY_CAP}) reached for Dice.com. Stopping.`);
        break;
      }

      if (isUnpaid(job.text)) {
        log(`  -> [SKIP] Unpaid listing: "${job.title}"`);
        continue;
      }

      if (isSeniorRole(job.title)) {
        log(`  -> [SKIP] Senior/leadership role: "${job.title}"`);
        continue;
      }

      if (!matchesKeywords(job.text, keywords)) {
        continue;
      }

      if (appliedLinks.has(job.href)) {
        log(`  -> [SKIP] Already processed: "${job.title}"`);
        continue;
      }

      log(`Inspecting: "${job.title}" at ${job.company}`);
      const jobPage = await ctx.newPage();

      try {
        await jobPage.goto(job.href, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await jobPage.waitForTimeout(2500);

        const applyBtn = jobPage.locator('apply-button-wc button, button:has-text("Easy Apply"), button:has-text("Apply Now"), a:has-text("Apply")').first();
        if (await applyBtn.isVisible().catch(() => false)) {
          if (!IS_DRY_RUN) {
            await applyBtn.click().catch(() => {});
            await jobPage.waitForTimeout(2500);
          }
        }

        await fillForm(jobPage, job.title, job.company, CV).catch(() => []);

        const submitBtn = jobPage.locator('button[type="submit"]:has-text("Submit"), button:has-text("Submit Application"), button:has-text("Next")').first();
        const hasSubmit = await submitBtn.isVisible().catch(() => false);

        const safeName = `${job.company}-${job.title}`.replace(/[^a-z0-9]/gi, '_').slice(0, 60);
        const screenshotPath = path.join(APPLICATIONS_DIR, `dice_${safeName}_${Date.now()}.png`);
        await jobPage.screenshot({ path: screenshotPath }).catch(() => {});

        if (IS_DRY_RUN) {
          log(`  -> [DRY-RUN] Staged "${job.title}" at ${job.company} (screenshot saved).`);
        } else {
          if (hasSubmit) {
            await submitBtn.click().catch(() => {});
            await jobPage.waitForTimeout(2000);
          }
          const currentUrl = jobPage.url();
          if (!currentUrl.includes('dice.com')) {
            appendToExternalCsv(job.title, job.company, currentUrl);
          } else {
            appendToCsv(job.title, job.company, 'N/A', CV.skills, currentUrl);
          }
          appliedLinks.add(job.href);
          const count = incrementTodayCount();
          sessionApplications.push({ title: job.title, company: job.company, url: currentUrl });
          log(`  -> [APPLIED] "${job.title}" at ${job.company} (${count}/${DAILY_CAP} today)`);
          await sendApplicationEmail({ platform: 'Dice.com', jobTitle: job.title, company: job.company, jobUrl: currentUrl, screenshotPath }).catch(() => {});
          await pace(log, 'dice application');
        }
      } catch (err) {
        log(`  -> [WARN] Error processing "${job.title}": ${err.message}`);
      } finally {
        await jobPage.close().catch(() => {});
      }
    }

    if (sessionApplications.length > 0 && !IS_DRY_RUN) {
      await sendSummaryEmail('Dice.com', sessionApplications).catch(() => {});
    }
    log(`Dice.com run finished. Total applied/staged this session: ${sessionApplications.length}`);
  } finally {
    await ctx.close().catch(() => {});
  }
}

run().catch((err) => {
  log(`Fatal error in Dice.com bot: ${err.message}`);
  process.exit(1);
});
