/**
 * Relocate.me International Jobs Auto-Apply Script
 * Scans https://relocate.me/international-jobs for matching international tech roles,
 * follows apply links, pre-fills application forms with verified CV facts,
 * and logs applications & screenshots.
 *
 * Usage:
 *   node bots/relocate-auto-apply.js                 # Live/headless run
 *   node bots/relocate-auto-apply.js --visible       # Watch mode: visible Chrome browser
 *   node bots/relocate-auto-apply.js --dry-run       # Dry run (pre-fill without submitting)
 */

const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const { CV, headless: envHeadless, browserChannel: envChannel, searchKeywords } = require('./config');
const { sendApplicationEmail, sendSummaryEmail } = require('./mailer');
const { pace, isUnpaid } = require('./pace');
const { fillForm } = require('./form-filler');

const ROOT_DIR = path.resolve(__dirname, '..');
const PROFILE_DIR = path.join(ROOT_DIR, '.relocate-chrome-profile');
const APPLICATIONS_DIR = path.join(ROOT_DIR, 'applications');
const CSV_FILE = path.join(ROOT_DIR, 'applications.csv');
const EXTERNAL_CSV = path.join(ROOT_DIR, 'external-applications.csv');
const STATE_FILE = path.join(ROOT_DIR, 'apply-state-relocate.json');
const LOG_FILE = path.join(ROOT_DIR, 'relocate-auto-apply.log');

const TARGET_URL = 'https://relocate.me/international-jobs';
const ARGS = process.argv.slice(2);
const IS_DRY_RUN = ARGS.includes('--dry-run');
const IS_VISIBLE = ARGS.includes('--visible') || ARGS.includes('watch') || ARGS.includes('--watch');
const DAILY_CAP = 30;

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
  const line = `"${date}","Relocate.me","${(role || '').replace(/"/g, '""')}","${(company || '').replace(/"/g, '""')}","${salary}","${skills}","${jobLink}"\n`;
  if (!fs.existsSync(CSV_FILE)) {
    fs.writeFileSync(CSV_FILE, 'Date,Site,Role,Company,Salary,Skills,JobLink\n');
  }
  fs.appendFileSync(CSV_FILE, line);
}

function appendToExternalCsv(role, company, jobLink) {
  const date = new Date().toISOString();
  const line = `"${date}","Relocate.me","${(role || '').replace(/"/g, '""')}","${(company || '').replace(/"/g, '""')}","${jobLink}"\n`;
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
  log(`Starting Relocate.me Bot [Mode: ${IS_DRY_RUN ? 'DRY-RUN' : 'LIVE'}] [Visible: ${IS_VISIBLE}]`);
  log('====================================================');

  const ctx = await launchBrowser();
  const page = ctx.pages()[0] || (await ctx.newPage());
  const sessionApplications = [];

  try {
    const keywords = (searchKeywords || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const appliedLinks = loadAppliedLinks();

    log(`Navigating to ${TARGET_URL}...`);
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(2000);

    const jobs = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('li.sn-row'));
      return rows.map((row) => {
        const titleLink = row.querySelector('.sn-row__title a');
        const preview = row.querySelector('.sn-row__preview');
        const href = titleLink ? titleLink.href : '';
        // URL format: https://relocate.me/<country>/<city>/<company>/<slug>
        const parts = href.replace(/^https?:\/\/[^/]+\//, '').split('/').filter(Boolean);
        const companySlug = parts[2] || 'Unknown';
        const company = companySlug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        return {
          title: titleLink ? titleLink.innerText.trim().replace(/\s+/g, ' ') : 'International Role',
          company,
          preview: preview ? preview.innerText.trim() : '',
          fullText: (row.innerText || '').trim(),
          href,
        };
      }).filter((j) => j.href);
    });

    log(`Found ${jobs.length} international job listings on Relocate.me.`);

    for (const job of jobs) {
      const state = getTodayCount();
      if (state.count >= DAILY_CAP) {
        log(`Daily cap (${DAILY_CAP}) reached for Relocate.me. Stopping.`);
        break;
      }

      if (isUnpaid(job.fullText)) {
        log(`  -> [SKIP] Unpaid listing: "${job.title}"`);
        continue;
      }

      if (isSeniorRole(job.title)) {
        log(`  -> [SKIP] Senior/leadership role: "${job.title}"`);
        continue;
      }

      if (!matchesKeywords(`${job.title} ${job.preview}`, keywords)) {
        continue;
      }

      if (appliedLinks.has(job.href)) {
        log(`  -> [SKIP] Already processed: "${job.title}"`);
        continue;
      }

      log(`Inspecting: "${job.title}" at ${job.company}`);
      const detailPage = await ctx.newPage();

      try {
        await detailPage.goto(job.href, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await detailPage.waitForTimeout(1500);

        const applyAnchor = detailPage.locator('a[data-track="apply"], a.njp-apply').first();
        const applyHref = await applyAnchor.getAttribute('href').catch(() => null);

        if (!applyHref) {
          log(`  -> [SKIP] No apply link found on ${job.href}`);
          continue;
        }

        if (appliedLinks.has(applyHref)) {
          log(`  -> [SKIP] External apply link already recorded: ${applyHref}`);
          continue;
        }

        log(`  -> Opening apply URL: ${applyHref}`);
        await detailPage.goto(applyHref, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        await detailPage.waitForTimeout(2500);

        const filled = await fillForm(detailPage, job.title, job.company, CV).catch(() => []);
        if (filled.length > 0) {
          log(`  -> Pre-filled ${filled.length} form field(s) using verified CV facts.`);
        }

        const safeName = `${job.company}-${job.title}`.replace(/[^a-z0-9]/gi, '_').slice(0, 60);
        const screenshotPath = path.join(APPLICATIONS_DIR, `relocate_${safeName}_${Date.now()}.png`);
        await detailPage.screenshot({ path: screenshotPath }).catch(() => {});

        if (IS_DRY_RUN) {
          log(`  -> [DRY-RUN] Staged "${job.title}" at ${job.company} (screenshot saved).`);
        } else {
          appendToExternalCsv(job.title, job.company, applyHref);
          appendToCsv(job.title, job.company, 'Relocation + Visa', CV.skills, applyHref);
          appliedLinks.add(job.href);
          appliedLinks.add(applyHref);
          const count = incrementTodayCount();
          sessionApplications.push({ title: job.title, company: job.company, url: applyHref });
          log(`  -> [LOGGED] "${job.title}" at ${job.company} (${count}/${DAILY_CAP} today)`);
          await sendApplicationEmail({ platform: 'Relocate.me', jobTitle: job.title, company: job.company, jobUrl: applyHref, screenshotPath }).catch(() => {});
          await pace(log, 'relocate.me application');
        }
      } catch (err) {
        log(`  -> [WARN] Error processing "${job.title}": ${err.message}`);
      } finally {
        await detailPage.close().catch(() => {});
      }
    }

    if (sessionApplications.length > 0 && !IS_DRY_RUN) {
      await sendSummaryEmail('Relocate.me', sessionApplications).catch(() => {});
    }
    log(`Relocate.me run finished. Total staged/logged this session: ${sessionApplications.length}`);
  } finally {
    await ctx.close().catch(() => {});
  }
}

run().catch((err) => {
  log(`Fatal error in Relocate.me bot: ${err.message}`);
  process.exit(1);
});
