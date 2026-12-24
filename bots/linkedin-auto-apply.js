/**
 * LinkedIn Auto-Apply (Easy Apply) for Internships
 * Automatically searches for Easy Apply internship listings on LinkedIn,
 * fills candidate details across multi-step modals, logs proof screenshots,
 * and supports --visible watch mode.
 *
 * Usage:
 *   node linkedin-auto-apply.js                    (Standard background run)
 *   node linkedin-auto-apply.js --visible          (Watch mode: visible Chrome browser)
 *   node linkedin-auto-apply.js --dry-run --visible (Dry-run mode: inspect forms without submitting)
 */

const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const { CV, CREDS, searchKeywords, searchLocation, headless: envHeadless, browserChannel: envChannel } = require('./config');
const { sendApplicationEmail, sendSummaryEmail, sendExternalJobEmail } = require('./mailer');
const { fillForm } = require('./form-filler');
const { pace, isUnpaid } = require('./pace');

const ROOT_DIR = path.resolve(__dirname, '..');
const PROFILE_DIR = path.join(ROOT_DIR, '.linkedin-chrome-profile');
const LOG_FILE = path.join(ROOT_DIR, 'linkedin-auto-apply.log');
const APPLICATIONS_DIR = path.join(ROOT_DIR, 'applications');

const ARGS = process.argv.slice(2);
const IS_VISIBLE = ARGS.includes('--visible') || ARGS.includes('watch') || ARGS.includes('--watch');
const IS_DRY_RUN = ARGS.includes('--dry-run');
const ONLY_EASY_APPLY = ARGS.includes('--easy-apply-only');

const emailArg = ARGS.find((arg) => arg.startsWith('--notify-email=') || arg.startsWith('--email='));
const NOTIFY_EMAIL = emailArg ? emailArg.split('=').slice(1).join('=') : 'tawareprathamesh7@gmail.com';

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

  const isLocked = (e) => /existing browser session|profile is already in use|in use|ProcessSingleton/i.test(String((e && e.message) || e));

  for (let attempt = 1; attempt <= 5; attempt++) {
    // Clean up stale lock files from previous runs to prevent about:blank hangs
    for (const file of ['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
      const lockPath = path.join(PROFILE_DIR, file);
      if (fs.existsSync(lockPath)) {
        try { fs.unlinkSync(lockPath); } catch {}
      }
    }

    try {
      return await chromium.launchPersistentContext(PROFILE_DIR, {
        channel: envChannel || 'chrome',
        ...launchOptions,
      });
    } catch (err) {
      if (!isLocked(err)) {
        try {
          return await chromium.launchPersistentContext(PROFILE_DIR, launchOptions);
        } catch (err2) {
          if (!isLocked(err2)) throw err2;
        }
      }
      if (attempt === 5) {
        throw new Error(`LinkedIn Chrome profile still in use after retries: ${err.message}`);
      }
      log(`[lock] LinkedIn Chrome profile busy — waiting 5s (attempt ${attempt}/5)...`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

async function verifyLogin(ctx, page) {
  log('Checking LinkedIn authentication status...');
  try {
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  } catch (err) {
    log(`Notice: Initial navigation retry due to browser startup: ${err.message.split('\n')[0]}`);
    await page.waitForTimeout(1500);
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  }
  await page.waitForTimeout(3000);

  if (page.url().includes('/feed') || page.url().includes('/jobs')) {
    log('LinkedIn session verified.');
    return page;
  }

  log('Session expired or not logged in. Navigating to LinkedIn login page...');
  await page.goto('https://www.linkedin.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2000);

  if (CREDS.linkedinEmail && CREDS.linkedinPassword && CREDS.linkedinPassword !== 'your-linkedin-password') {
    const userBox = page.locator('#username, input[name="session_key"]').first();
    if (await userBox.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false)) {
      log(`Auto-filling LinkedIn login for ${CREDS.linkedinEmail}...`);
      await userBox.fill(CREDS.linkedinEmail);
      await page.locator('#password, input[name="session_password"]').first().fill(CREDS.linkedinPassword);
      await page.locator('button[type="submit"]:has-text("Sign in"), button:has-text("Sign in")').first().click();
      await page.waitForTimeout(5000);
    }
  }

  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    for (const p of ctx.pages()) {
      try {
        if (p.url().includes('/feed') || p.url().includes('/jobs') || p.url().includes('/mynetwork')) {
          log('LinkedIn login successful. Persistent profile saved.');
          return p;
        }
      } catch {}
    }
    await page.waitForTimeout(2000);
  }
  throw new Error('LinkedIn authentication timed out after 5 minutes.');
}

async function handleEasyApplyForm(page, jobTitle, companyName, jobUrl = '') {
  // Wait up to 8 seconds for the Easy Apply modal dialog to appear
  const modalHandle = await page.waitForSelector(
    'dialog, [role="dialog"], div.jobs-easy-apply-modal, div.artdeco-modal[role="dialog"], div[role="dialog"], .jobs-easy-apply-content, div.artdeco-modal',
    { state: 'visible', timeout: 8000 }
  ).catch(() => null);

  if (!modalHandle) {
    log(`[SKIP] Easy Apply modal did not open for "${jobTitle}" at ${companyName}`);
    return false;
  }

  const modal = page.locator('dialog, [role="dialog"], div.jobs-easy-apply-modal, div.artdeco-modal[role="dialog"], div[role="dialog"], .artdeco-modal').first();

  let stepCount = 0;
  const maxSteps = 12;
  let lastModalHtml = '';

  while (stepCount < maxSteps) {
    stepCount++;
    await page.waitForTimeout(1000);
    // Wait for internal modal loading spinner to finish if present
    await page.waitForSelector('dialog [data-testid="loader"], .artdeco-loader', { state: 'detached', timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(500);

    // Auto fill all inputs using smart form filler
    await fillForm(modal, jobTitle, companyName, CV);

    // Check buttons: Submit vs Next vs Review
    const submitBtn = modal.locator([
      'button:has-text("Submit application")',
      'button[aria-label*="Submit application"]',
      'button:has-text("Submit")',
      'footer button:has-text("Submit")'
    ].join(', ')).first();

    const nextBtn = modal.locator([
      'button:has-text("Next")',
      'button:has-text("Review")',
      'button[aria-label*="Continue to next step"]',
      'button[aria-label*="Review your application"]',
      'footer button.artdeco-button--primary'
    ].join(', ')).first();

    const safeCompany = companyName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 30);
    const timeStamp = Date.now();

    if (await submitBtn.isVisible().catch(() => false)) {
      if (IS_DRY_RUN) {
        const screenshotPath = path.join(APPLICATIONS_DIR, `linkedin_dryrun_${safeCompany}_${timeStamp}.png`);
        await page.screenshot({ path: screenshotPath }).catch(() => {});
        log(`[DRY-RUN] Ready to submit LinkedIn application for "${jobTitle}" at ${companyName}`);
        
        // Close modal
        await modal.locator('button[aria-label*="Dismiss"], button.artdeco-modal__dismiss').first().click().catch(() => {});
        await page.waitForTimeout(1000);
        await page.locator('button:has-text("Discard"), button[data-control-name="discard_application_confirm_btn"]').first().click().catch(() => {});
        return false;
      }

      await submitBtn.click().catch(() => submitBtn.click({ force: true }));
      await page.waitForTimeout(3000);

      const screenshotPath = path.join(APPLICATIONS_DIR, `linkedin_applied_${safeCompany}_${timeStamp}.png`);
      await page.screenshot({ path: screenshotPath }).catch(() => {});
      log(`[APPLIED] LinkedIn Easy Apply submitted for "${jobTitle}" at ${companyName} (Proof: ${path.basename(screenshotPath)})`);
      await sendApplicationEmail({ platform: 'LinkedIn', jobTitle, company: companyName, screenshotPath, jobUrl });

      // Close completion modal if present
      const closeBtn = modal.locator('button[aria-label*="Dismiss"], button:has-text("Done")').first();
      if (await closeBtn.isVisible().catch(() => false)) {
        await closeBtn.click().catch(() => {});
      }
      await pace(log, 'application submitted');   // 7.5-15s human-like gap (reduced by half)
      return true;
    }

    if (await nextBtn.isVisible().catch(() => false)) {
      const currentHtml = await modal.evaluate(el => el.innerHTML).catch(() => '');
      if (currentHtml === lastModalHtml) {
        // Retry fill form if stuck on step
        await fillForm(modal, jobTitle, companyName, CV);
      }
      lastModalHtml = currentHtml;

      await nextBtn.click().catch(() => nextBtn.click({ force: true }));
      await page.waitForTimeout(1500);
    } else {
      break; // No next or submit button available
    }
  }

  // Dismiss modal if incomplete
  const dismissBtn = modal.locator('button[aria-label*="Dismiss"], button.artdeco-modal__dismiss, button[data-test-modal-close-btn]').first();
  if (await dismissBtn.isVisible().catch(() => false)) {
    await dismissBtn.click().catch(() => {});
    await page.waitForTimeout(500);
    await page.locator('button:has-text("Discard"), button[data-control-name="discard_application_confirm_btn"], button[data-test-dialog-secondary-action]').first().click().catch(() => {});
  }
  return false;
}

async function processSearchKeyword(ctx, page, keywordOrUrl, sessionApplications, sessionExternalJobs = []) {
  let isDirectUrl = keywordOrUrl.startsWith('http://') || keywordOrUrl.startsWith('https://');
  let searchUrl = keywordOrUrl;
  
  if (isDirectUrl) {
    if (searchUrl.endsWith('?') || searchUrl.endsWith('&')) searchUrl = searchUrl.slice(0, -1);
  } else {
    // Include &f_AL=true ONLY if user specifically requested --easy-apply-only; otherwise discover ALL internships so non-Easy-Apply can be emailed
    const easyApplyParam = ONLY_EASY_APPLY ? '&f_AL=true' : '';
    const locParam = searchLocation ? `&location=${encodeURIComponent(searchLocation)}` : '';
    // Use f_TPR=r604800 (past week) for broad, high-volume recent postings
    searchUrl = `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(keywordOrUrl)}${locParam}${easyApplyParam}&f_TPR=r604800&origin=JOB_SEARCH_PAGE_JOB_FILTER`;
  }

  log(`--- LinkedIn Searching: "${keywordOrUrl}" -> ${searchUrl} ---`);

  await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  
  // Wait up to 15s for either legacy cards or AI-layout dismiss buttons to appear
  await page.waitForSelector(
    'button[aria-label*="Dismiss"][aria-label*="job"], .job-card-container, .jobs-search-results-list__list-item, div[data-job-id], li[data-occluded-item-urn]',
    { state: 'visible', timeout: 15000 }
  ).catch(() => null);

  // Close any AI search info banner or toast if visible
  const dismissToast = page.locator('button[aria-label="Dismiss"], button:has-text("Learn more") ~ button, div[role="alert"] button').first();
  if (await dismissToast.isVisible().catch(() => false)) {
    await dismissToast.click().catch(() => {});
    await page.waitForTimeout(500);
  }

  // Scroll jobs sidebar list to trigger lazy-loaded cards
  const jobListContainer = page.locator('.jobs-search-results-list, div.jobs-search-results-list, .scaffold-layout__list-container, ul.jobs-search__results-list, main').first();
  if (await jobListContainer.isVisible().catch(() => false)) {
    for (const y of [300, 600, 900, 1200, 1800, 2400]) {
      await jobListContainer.evaluate((el, scrollY) => el.scrollTo(0, scrollY), y).catch(() => {});
      await page.waitForTimeout(200);
    }
  }

  // Detect cards: either legacy card containers or new LinkedIn AI-search layout
  let cardItems = [];

  const legacyCards = await page.locator([
    '.job-card-container',
    '.jobs-search-results-list__list-item',
    'div[data-job-id]',
    'li.ember-view[data-occluded-item-urn]',
    '.scaffold-layout__list-item',
    'li[data-occluded-item-urn]'
  ].join(', ')).all();

  if (legacyCards.length > 0) {
    cardItems = legacyCards.map((loc) => ({ type: 'legacy', locator: loc }));
  } else {
    // New LinkedIn AI-search layout (cards identified by their dismiss button)
    const dismissBtns = await page.locator('button[aria-label*="Dismiss"][aria-label*="job"]').all();
    for (const btn of dismissBtns) {
      const aria = await btn.getAttribute('aria-label').catch(() => '');
      if (aria) {
        cardItems.push({ type: 'ai-layout', btnLocator: btn, aria });
      }
    }
  }

  log(`Found ${cardItems.length} internship listings for search (Easy Apply + External).`);

  const processed = new Set();
  let appliedCount = 0;
  let externalCount = 0;
  const limit = isDirectUrl ? Math.min(cardItems.length, 25) : Math.min(cardItems.length, 15);

  for (let i = 0; i < limit; i++) {
    const item = cardItems[i];
    try {
      let title = 'Internship';
      let company = 'Company';
      let jobListingUrl = '';

      if (item.type === 'ai-layout') {
        const aria = item.aria;
        const titleMatch = aria.match(/^Dismiss\s+(.*?)\s+job$/i);
        title = titleMatch ? titleMatch[1].trim() : 'Internship';

        const cardButton = page.locator(`div[role="button"]:has(button[aria-label="${aria}"])`).first();
        const text = await cardButton.innerText().catch(() => '');
        const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
        company = (lines.length > 2 ? lines[2] : (lines[1] || 'Company')).trim();

        const key = `${title}::${company}`.toLowerCase();
        if (processed.has(key)) continue;
        processed.add(key);

        if (text.toLowerCase().includes('applied')) {
          log(`[SKIP] Already applied on LinkedIn to "${title}" at ${company}`);
          continue;
        }

        if (isUnpaid(`${title} ${text}`)) {
          log(`[SKIP] Unpaid internship listing skipped: "${title}" at ${company}`);
          continue;
        }

        // Click role="button" card container to load details in the right pane
        await cardButton.click({ force: true }).catch(() => {});
        await page.waitForTimeout(2500);

        const pageUrl = page.url();
        const idMatch = pageUrl.match(/currentJobId=(\d+)/) || pageUrl.match(/\/jobs\/view\/(\d+)/);
        if (idMatch) {
          jobListingUrl = `https://www.linkedin.com/jobs/view/${idMatch[1]}/`;
        } else {
          jobListingUrl = pageUrl;
        }
      } else {
        const card = item.locator;
        await card.scrollIntoViewIfNeeded().catch(() => {});
        await page.waitForTimeout(300);

        const titleEl = card.locator('.job-card-list__title, a.job-card-container__link, a[class*="title"], .job-card-square__title').first();
        const companyEl = card.locator('.job-card-container__primary-description, .job-card-container__company-name, .job-card-container__subtitle').first();

        title = (await titleEl.textContent().catch(() => 'Internship')).trim();
        company = (await companyEl.textContent().catch(() => 'Company')).trim();

        const key = `${title}::${company}`.toLowerCase();
        if (processed.has(key)) continue;
        processed.add(key);

        const cardText = (await card.textContent().catch(() => '')).toLowerCase();
        if (cardText.includes('applied')) {
          log(`[SKIP] Already applied on LinkedIn to "${title}" at ${company}`);
          continue;
        }

        if (isUnpaid(`${title} ${cardText}`)) {
          log(`[SKIP] Unpaid internship listing skipped: "${title}" at ${company}`);
          continue;
        }

        const titleLink = card.locator('a.job-card-list__title, a.job-card-container__link, a[href*="/jobs/view"]').first();
        const href = await titleLink.getAttribute('href').catch(() => '');
        if (href) {
          const cleanHref = href.split('?')[0];
          jobListingUrl = cleanHref.startsWith('http') ? cleanHref : `https://www.linkedin.com${cleanHref}`;
        }
        if (!jobListingUrl) {
          const dataJobId = await card.getAttribute('data-job-id').catch(() => '');
          if (dataJobId) jobListingUrl = `https://www.linkedin.com/jobs/view/${dataJobId}/`;
        }

        if (await titleLink.isVisible().catch(() => false)) {
          await titleLink.click().catch(() => titleLink.click({ force: true }));
        } else {
          await card.click().catch(() => card.click({ force: true }));
        }
        await page.waitForTimeout(2500);

        if (!jobListingUrl) jobListingUrl = page.url();
      }

      // Check full job details for unpaid listing
      const detailPane = page.locator('.jobs-search__job-details, .jobs-description-content, div.job-view-layout, .jobs-details, .scaffold-layout__detail, .job-details-jobs-unified-top-card, main').first();
      const detailText = (await detailPane.textContent().catch(() => '')).toLowerCase();
      if (isUnpaid(detailText)) {
        log(`[SKIP] Unpaid internship description skipped: "${title}" at ${company}`);
        continue;
      }

      // Check for Easy Apply
      const applyBtn = page.locator([
        'button[aria-label*="Easy Apply to" i]',
        'button[aria-label="Easy Apply to this job"]',
        'div.jobs-apply-button--top-card button:has-text("Easy Apply")',
        'div.jobs-s-apply button:has-text("Easy Apply")',
        'button.jobs-apply-button:has-text("Easy Apply")',
        '.jobs-search__job-details button:has-text("Easy Apply")',
        '.job-details-jobs-unified-top-card button:has-text("Easy Apply")'
      ].join(', ')).first();

      const hasEasyApply = await applyBtn.waitFor({ state: 'visible', timeout: 3500 }).then(() => true).catch(() => false);

      if (hasEasyApply) {
        // --- 1. EASY APPLY ---
        log(`[EASY-APPLY] Found Easy Apply for "${title}" at ${company}`);
        await applyBtn.scrollIntoViewIfNeeded().catch(() => {});
        await applyBtn.click().catch(() => applyBtn.click({ force: true }));
        const res = await handleEasyApplyForm(page, title, company, jobListingUrl);
        if (res) {
          appliedCount++;
          sessionApplications.push({ title, company, url: jobListingUrl });
        }
      } else {
        // --- 2. NO EASY APPLY (EXTERNAL APPLICATION) ---
        log(`[NO EASY-APPLY] "${title}" at ${company} requires external application.`);
        
        let externalApplyUrl = '';
        const extLinks = await page.locator('a[href*="/safety/go"], a:has-text("Go to company site"), a[href*="http"]:has-text("Apply"), a.jobs-apply-button').all();
        for (const el of extLinks) {
          let rawHref = await el.getAttribute('href').catch(() => '');
          if (rawHref.includes('/safety/go')) {
            const m = rawHref.match(/url=([^&]+)/);
            if (m) rawHref = decodeURIComponent(m[1]);
          }
          if (rawHref.startsWith('http') && !rawHref.includes('linkedin.com/jobs/search') && !rawHref.includes('linkedin.com/safety/go')) {
            externalApplyUrl = rawHref;
            break;
          }
        }

        const effectiveUrl = externalApplyUrl || jobListingUrl || page.url();
        log(`  -> Sending application link to ${NOTIFY_EMAIL}: ${effectiveUrl}`);

        externalCount++;
        sessionExternalJobs.push({ title, company, url: effectiveUrl, linkedInUrl: jobListingUrl });

        await sendExternalJobEmail({
          platform: 'LinkedIn',
          jobTitle: title,
          company,
          jobUrl: effectiveUrl,
          recipientEmail: NOTIFY_EMAIL,
        });
      }
    } catch (err) {
      log(`Warning: Error processing LinkedIn job #${i + 1}: ${err.message.split('\n')[0]}`);
    }
  }

  log(`Completed LinkedIn search round for "${keywordOrUrl}": ${appliedCount} Easy Apply submitted, ${externalCount} external link(s) recorded/emailed to ${NOTIFY_EMAIL}.\n`);
}

(async () => {
  log(`Starting LinkedIn Auto-Apply (Mode: ${IS_DRY_RUN ? 'DRY-RUN' : 'LIVE'}, Visible: ${IS_VISIBLE})`);
  log(`Notification Email for non-Easy Apply links: ${NOTIFY_EMAIL}`);

  const ctx = await launchBrowser();
  await new Promise((r) => setTimeout(r, 1000));
  let page = ctx.pages()[0] || (await ctx.newPage());

  try {
    page = await verifyLogin(ctx, page);

    const customUrlArg = ARGS.find((arg) => arg.startsWith('--url='));
    let customUrl = customUrlArg ? customUrlArg.split('=').slice(1).join('=') : ARGS.find((arg) => arg.startsWith('http://') || arg.startsWith('https://'));

    const sessionApplications = [];
    const sessionExternalJobs = [];

    if (customUrl) {
      await processSearchKeyword(ctx, page, customUrl, sessionApplications, sessionExternalJobs);
    } else {
      const keywords = searchKeywords.split(',').map((k) => k.trim()).filter(Boolean);
      for (const keyword of keywords) {
        await processSearchKeyword(ctx, page, keyword, sessionApplications, sessionExternalJobs);
      }
    }

    log(`LinkedIn Auto-Apply session completed successfully: ${sessionApplications.length} Easy Apply submitted, ${sessionExternalJobs.length} external links sent to ${NOTIFY_EMAIL}.`);
    await sendSummaryEmail({
      platform: 'LinkedIn',
      appliedCount: sessionApplications.length,
      applications: sessionApplications,
      externalJobs: sessionExternalJobs,
    });
  } catch (err) {
    log(`ERROR during LinkedIn auto-apply: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await ctx.close();
  }
})();

