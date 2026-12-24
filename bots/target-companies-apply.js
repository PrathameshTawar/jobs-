/**
 * Target Companies Auto-Apply Script
 * Scans career opportunities for the 133 specified target companies across Naukri and LinkedIn.
 * Auto-fills candidate details for matching internship/entry-level roles and records screenshot proofs.
 *
 * Usage:
 *   node target-companies-apply.js
 *   node target-companies-apply.js --visible
 *   node target-companies-apply.js --platform=naukri --visible
 *   node target-companies-apply.js --platform=linkedin --visible
 */

const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const { CV, CREDS, headless: envHeadless, browserChannel: envChannel } = require('./config');
const { pace, isUnpaid } = require('./pace');

const ROOT_DIR = path.resolve(__dirname, '..');
const TARGET_COMPANIES = require(path.join(ROOT_DIR, 'target-companies.json'));
const APPLICATIONS_DIR = path.join(ROOT_DIR, 'applications');
const LOG_FILE = path.join(ROOT_DIR, 'target-companies-apply.log');
const CSV_FILE = path.join(ROOT_DIR, 'applications.csv');

const ARGS = process.argv.slice(2);
const IS_VISIBLE = ARGS.includes('--visible') || ARGS.includes('watch') || ARGS.includes('--watch');
const IS_DRY_RUN = ARGS.includes('--dry-run');
const PLATFORM_ARG = ARGS.find((a) => a.startsWith('--platform=')) ? ARGS.find((a) => a.startsWith('--platform=')).split('=')[1].toLowerCase() : 'all';
const COMPANY_ARG = ARGS.find((a) => a.startsWith('--company=')) ? ARGS.find((a) => a.startsWith('--company=')).split('=')[1].trim().toLowerCase() : null;

let targetList = TARGET_COMPANIES;
if (COMPANY_ARG) {
  targetList = TARGET_COMPANIES.filter(c => c.toLowerCase().includes(COMPANY_ARG));
  if (targetList.length === 0) targetList = [COMPANY_ARG];
}

if (!fs.existsSync(APPLICATIONS_DIR)) {
  fs.mkdirSync(APPLICATIONS_DIR, { recursive: true });
}

function appendToCsv(site, role, company, salary = 'N/A', skills = CV.skills || '', jobLink = '') {
  const date = new Date().toISOString();
  const line = `"${date}","${site}","${(role || '').replace(/"/g, '""')}","${(company || '').replace(/"/g, '""')}","${salary}","${skills}","${jobLink}"\n`;
  if (!fs.existsSync(CSV_FILE)) {
    fs.writeFileSync(CSV_FILE, 'Date,Site,Role,Company,Salary,Skills,JobLink\n');
  }
  fs.appendFileSync(CSV_FILE, line);
}

const log = (msg) => {
  const line = `[${new Date().toLocaleString()}] ${msg}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {}
};

async function launchBrowser(profileDir) {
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

  const isLocked = (e) => /existing browser session|profile is already in use|in use|ProcessSingleton/i.test(String((e && e.message) || e));

  for (let attempt = 1; attempt <= 5; attempt++) {
    for (const file of ['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
      const lockPath = path.join(profileDir, file);
      if (fs.existsSync(lockPath)) {
        try { fs.unlinkSync(lockPath); } catch {}
      }
    }

    try {
      return await chromium.launchPersistentContext(profileDir, {
        channel: envChannel || 'chrome',
        ...launchOptions,
      });
    } catch (err) {
      if (!isLocked(err)) {
        try {
          return await chromium.launchPersistentContext(profileDir, launchOptions);
        } catch (err2) {
          if (!isLocked(err2)) throw err2;
        }
      }
      if (attempt === 5) {
        throw new Error(`Chrome profile still in use after retries: ${err.message}`);
      }
      log(`[lock] Chrome profile busy — waiting 5s (attempt ${attempt}/5)...`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

// -------------------------------------------------------------
// NAUKRI TARGET COMPANY AUTOMATION
// -------------------------------------------------------------
async function runNaukriTargetSearch() {
  log('====================================================');
  log(`Starting Target Companies Automation on NAUKRI (${targetList.length} companies) [Mode: ${IS_DRY_RUN ? 'DRY-RUN' : 'LIVE'}]`);
  log('====================================================');

  const profileDir = path.join(ROOT_DIR, '.naukri-chrome-profile');
  const ctx = await launchBrowser(profileDir);
  let page = ctx.pages()[0] || (await ctx.newPage());

  try {
    log('Verifying Naukri session status...');
    await page.goto('https://www.naukri.com/mnjuser/profile', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(2000);

    let appliedTotal = 0;

    for (let i = 0; i < targetList.length; i++) {
      const company = targetList[i];
      const searchUrl = `https://www.naukri.com/jobs-in-india?k=${encodeURIComponent(company + ' intern')}&experience=0`;
      log(`[${i + 1}/${targetList.length}] Searching Naukri for "${company}"...`);

      try {
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForTimeout(2000);

        const jobTuples = await page.locator('.srp-jobtuple-wrapper, article.jobTuple, div.cust-job-tuple').all();
        if (jobTuples.length === 0) {
          log(`  -> No direct internship listings found for ${company}`);
          continue;
        }

        log(`  -> Found ${jobTuples.length} listing(s) for ${company}`);
        for (let j = 0; j < Math.min(jobTuples.length, 3); j++) {
          const tuple = jobTuples[j];
          await tuple.scrollIntoViewIfNeeded().catch(() => {});

          const titleEl = tuple.locator('a.title, .title, a[class*="title"]').first();
          const title = (await titleEl.textContent().catch(() => 'Internship')).trim();

          const tupleText = (await tuple.textContent().catch(() => '')).toLowerCase();
          if (tupleText.includes('applied')) {
            log(`  -> [SKIP] Already applied to "${title}" at ${company}`);
            continue;
          }

          if (isUnpaid(title, tupleText)) {
            log(`  -> [SKIP] Unpaid internship filtered: "${title}" at ${company}`);
            continue;
          }

          const applyBtn = tuple.locator('button:has-text("Apply"), .apply-button, span:has-text("Apply")').first();
          if (await applyBtn.isVisible().catch(() => false)) {
            const timeStamp = Date.now();
            const safeCompany = company.replace(/[^a-zA-Z0-9_-]/g, '_');

            if (IS_DRY_RUN) {
              const screenshotPath = path.join(APPLICATIONS_DIR, `naukri_target_dryrun_${safeCompany}_${timeStamp}.png`);
              await page.screenshot({ path: screenshotPath }).catch(() => {});
              log(`  -> [DRY-RUN] Inspected application for "${title}" at ${company} (Proof: ${path.basename(screenshotPath)})`);
            } else {
              await applyBtn.click({ force: true });
              await page.waitForTimeout(2000);
              const screenshotPath = path.join(APPLICATIONS_DIR, `naukri_target_applied_${safeCompany}_${timeStamp}.png`);
              await page.screenshot({ path: screenshotPath }).catch(() => {});
              log(`  -> [APPLIED] Submitted application for "${title}" at ${company} (Proof: ${path.basename(screenshotPath)})`);
              appendToCsv('Naukri', title, company, 'N/A', CV.skills || '', searchUrl);
              appliedTotal++;
              await pace();
            }
          }
        }
      } catch (err) {
        log(`  -> Error processing ${company}: ${err.message.split('\n')[0]}`);
      }
    }

    log(`Naukri Target Search Completed: ${appliedTotal} application(s) processed.`);
  } finally {
    await ctx.close();
  }
}

// -------------------------------------------------------------
// LINKEDIN TARGET COMPANY AUTOMATION
// -------------------------------------------------------------
async function runLinkedInTargetSearch() {
  log('====================================================');
  log(`Starting Target Companies Automation on LINKEDIN (${targetList.length} companies) [Mode: ${IS_DRY_RUN ? 'DRY-RUN' : 'LIVE'}]`);
  log('====================================================');

  const profileDir = path.join(ROOT_DIR, '.linkedin-chrome-profile');
  const ctx = await launchBrowser(profileDir);
  let page = ctx.pages()[0] || (await ctx.newPage());

  try {
    log('Verifying LinkedIn session status...');
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);

    let appliedTotal = 0;

    for (let i = 0; i < targetList.length; i++) {
      const company = targetList[i];
      const searchUrl = `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(company + ' intern')}&f_AL=true&origin=JOB_SEARCH_PAGE_JOB_FILTER`;
      log(`[${i + 1}/${targetList.length}] Searching LinkedIn for "${company}"...`);

      try {
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForTimeout(2500);

        const jobCards = await page.locator('.job-card-container, .jobs-search-results-list__list-item, div[data-job-id]').all();
        if (jobCards.length === 0) {
          log(`  -> No Easy Apply listings found on LinkedIn for ${company}`);
          continue;
        }

        log(`  -> Found ${jobCards.length} Easy Apply listing(s) for ${company}`);
        for (let j = 0; j < Math.min(jobCards.length, 3); j++) {
          const card = jobCards[j];
          await card.scrollIntoViewIfNeeded().catch(() => {});

          const titleEl = card.locator('.job-card-list__title, a.job-card-container__link, a[class*="title"]').first();
          const title = (await titleEl.textContent().catch(() => 'Internship')).trim();

          const cardText = (await card.textContent().catch(() => '')).toLowerCase();
          if (cardText.includes('applied')) {
            log(`  -> [SKIP] Already applied on LinkedIn to "${title}" at ${company}`);
            continue;
          }

          if (isUnpaid(title, cardText)) {
            log(`  -> [SKIP] Unpaid internship skipped: "${title}" at ${company}`);
            continue;
          }

          await titleEl.click({ force: true }).catch(() => {});
          await page.waitForTimeout(1500);

          const applyBtn = page.locator('button.jobs-apply-button, button:has-text("Easy Apply"), .jobs-s-apply button').first();
          if (await applyBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
            await applyBtn.click({ force: true });
            await page.waitForTimeout(2000);

            const modal = page.locator('.jobs-easy-apply-modal, .artdeco-modal[role="dialog"], div[role="dialog"]').first();
            if (await modal.isVisible({ timeout: 4000 }).catch(() => false)) {
              const inputs = await modal.locator('input[type="text"], input[type="number"], textarea').all();
              for (const input of inputs) {
                if (!(await input.isVisible().catch(() => false))) continue;
                const label = await input.evaluate((el) => el.parentElement ? el.parentElement.innerText.toLowerCase() : '').catch(() => '');
                if (label.includes('phone')) await input.fill(CV.phone || '+91 9999999999').catch(() => {});
                else if (label.includes('experience')) await input.fill('1').catch(() => {});
                else if (label.includes('city') || label.includes('location')) await input.fill(CV.location || 'Pune').catch(() => {});
              }

              const submitBtn = modal.locator('button:has-text("Submit application"), button[aria-label*="Submit application"]').first();
              const nextBtn = modal.locator('button:has-text("Next"), button:has-text("Review")').first();

              if (await nextBtn.isVisible().catch(() => false)) {
                await nextBtn.click({ force: true }).catch(() => {});
                await page.waitForTimeout(1000);
              }

              const timeStamp = Date.now();
              const safeCompany = company.replace(/[^a-zA-Z0-9_-]/g, '_');

              if (IS_DRY_RUN) {
                const screenshotPath = path.join(APPLICATIONS_DIR, `linkedin_target_dryrun_${safeCompany}_${timeStamp}.png`);
                await page.screenshot({ path: screenshotPath }).catch(() => {});
                log(`  -> [DRY-RUN] Inspected LinkedIn Easy Apply for "${title}" at ${company} (Proof: ${path.basename(screenshotPath)})`);

                // Close/dismiss modal in dry-run mode
                const dismissBtn = modal.locator('button[aria-label*="Dismiss"], button[aria-label*="Close"], button.artdeco-modal__dismiss').first();
                if (await dismissBtn.isVisible().catch(() => false)) {
                  await dismissBtn.click({ force: true }).catch(() => {});
                  const discardBtn = page.locator('button[data-control-name="discard_application_confirm_btn"], button:has-text("Discard")').first();
                  if (await discardBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
                    await discardBtn.click({ force: true }).catch(() => {});
                  }
                }
              } else {
                if (await submitBtn.isVisible().catch(() => false)) {
                  await submitBtn.click({ force: true }).catch(() => {});
                  await page.waitForTimeout(2000);
                  const screenshotPath = path.join(APPLICATIONS_DIR, `linkedin_target_applied_${safeCompany}_${timeStamp}.png`);
                  await page.screenshot({ path: screenshotPath }).catch(() => {});
                  log(`  -> [APPLIED] Processed LinkedIn Easy Apply for "${title}" at ${company} (Proof: ${path.basename(screenshotPath)})`);
                  appendToCsv('LinkedIn', title, company, 'N/A', CV.skills || '', searchUrl);
                  appliedTotal++;
                  await pace();
                } else {
                  log(`  -> [WARN] Submit button not visible for "${title}" at ${company}; not submitted.`);
                }
              }
            }
          }
        }
      } catch (err) {
        log(`  -> Error processing ${company}: ${err.message.split('\n')[0]}`);
      }
    }

    log(`LinkedIn Target Search Completed: ${appliedTotal} application(s) processed.`);
  } finally {
    await ctx.close();
  }
}

(async () => {
  log(`Starting Target Companies Automation Script for ${targetList.length} Companies`);
  if (PLATFORM_ARG === 'naukri' || PLATFORM_ARG === 'all') {
    await runNaukriTargetSearch();
  }
  if (PLATFORM_ARG === 'linkedin' || PLATFORM_ARG === 'all') {
    await runLinkedInTargetSearch();
  }
  log(`Target Companies Automation Session Completed.`);
})();
