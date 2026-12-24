/**
 * mailer.js — sends email notification after each job application.
 *
 * Uses Gmail with an App Password (not your main password).
 * Set NOTIFY_EMAIL and GMAIL_APP_PASSWORD in .env to enable.
 *
 * To generate a Gmail App Password:
 *   1. Go to https://myaccount.google.com/security
 *   2. Enable 2-Step Verification (required)
 *   3. Search "App passwords" → create one for "Mail"
 *   4. Paste the 16-char password into GMAIL_APP_PASSWORD in .env
 */

const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const ROOT_DIR = path.resolve(__dirname, '..');
const envFile = fs.existsSync(path.join(ROOT_DIR, '.env')) ? path.join(ROOT_DIR, '.env') : path.join(__dirname, '.env');
const E = loadEnv(envFile);
const g = (k, d = '') => (E[k] != null && E[k] !== '' ? E[k] : (process.env[k] || d));

const NOTIFY_EMAIL = g('NOTIFY_EMAIL') || 'tawareprathamesh7@gmail.com';
const GMAIL_APP_PASSWORD = g('GMAIL_APP_PASSWORD') || g('GOOGLE_PASSWORD');
const GMAIL_USER = g('GMAIL_USER') || g('GOOGLE_EMAIL') || g('NOTIFY_EMAIL') || g('EMAIL');

let transporter = null;

function getTransporter() {
  if (!GMAIL_APP_PASSWORD) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: GMAIL_USER,
        pass: GMAIL_APP_PASSWORD.replace(/\s+/g, ''), // strip spaces from app password
      },
    });
  }
  return transporter;
}

const EXTERNAL_CSV_FILE = path.join(ROOT_DIR, 'external-applications.csv');

/**
 * Record external application link to CSV file.
 */
function recordExternalLinkCsv(platform, title, company, jobUrl) {
  try {
    const date = new Date().toISOString();
    const line = `"${date}","${platform}","${(title || '').replace(/"/g, '""')}","${(company || '').replace(/"/g, '""')}","${jobUrl}"\n`;
    if (!fs.existsSync(EXTERNAL_CSV_FILE)) {
      fs.writeFileSync(EXTERNAL_CSV_FILE, 'Date,Platform,Role,Company,JobLink\n');
    }
    fs.appendFileSync(EXTERNAL_CSV_FILE, line);
  } catch (err) {
    console.warn(`[mailer] Failed to append external application to CSV: ${err.message}`);
  }
}

/**
 * Send an email with the application link for jobs that require external/manual application.
 * @param {object} opts
 * @param {string} opts.platform         - Platform (e.g. 'LinkedIn')
 * @param {string} opts.jobTitle         - Job title
 * @param {string} opts.company          - Company name
 * @param {string} opts.jobUrl           - Job post / application URL
 * @param {string} [opts.recipientEmail] - Target email (defaults to tawareprathamesh7@gmail.com)
 */
async function sendExternalJobEmail({ platform = 'LinkedIn', jobTitle, company, jobUrl, recipientEmail = '' }) {
  const targetEmail = recipientEmail || NOTIFY_EMAIL || 'tawareprathamesh7@gmail.com';
  
  // Record to CSV regardless of email transporter state
  recordExternalLinkCsv(platform, jobTitle, company, jobUrl);

  const t = getTransporter();
  if (!t) {
    console.log(`[EXTERNAL-LINK] Saved link for "${jobTitle}" at ${company} (Email notification skipped: GMAIL_APP_PASSWORD not set in .env): ${jobUrl}`);
    return false;
  }

  const subject = `🔗 [${platform}] External Application Link: ${jobTitle} at ${company}`;
  const detectedAt = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px;">
      <h2 style="color: #0a66c2; margin-top: 0;">🔗 ${platform} External Application Link</h2>
      <p style="color: #4a5568; font-size: 15px; line-height: 1.5;">
        This internship does not offer LinkedIn Easy Apply. Here is the direct link to review and submit your application:
      </p>
      
      <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
        <tr>
          <td style="padding: 10px; font-weight: bold; background: #f8fafc; width: 130px; border: 1px solid #e2e8f0;">Job Title</td>
          <td style="padding: 10px; border: 1px solid #e2e8f0; font-weight: 600; color: #1a202c;">${jobTitle}</td>
        </tr>
        <tr>
          <td style="padding: 10px; font-weight: bold; background: #f8fafc; border: 1px solid #e2e8f0;">Company</td>
          <td style="padding: 10px; border: 1px solid #e2e8f0;">${company}</td>
        </tr>
        <tr>
          <td style="padding: 10px; font-weight: bold; background: #f8fafc; border: 1px solid #e2e8f0;">Platform</td>
          <td style="padding: 10px; border: 1px solid #e2e8f0;">${platform}</td>
        </tr>
        <tr>
          <td style="padding: 10px; font-weight: bold; background: #f8fafc; border: 1px solid #e2e8f0;">Captured At</td>
          <td style="padding: 10px; border: 1px solid #e2e8f0;">${detectedAt}</td>
        </tr>
      </table>

      <div style="text-align: center; margin: 30px 0;">
        <a href="${jobUrl}" style="background-color: #0a66c2; color: #ffffff; padding: 12px 26px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; font-size: 16px;">
          Open Application Page &rarr;
        </a>
      </div>

      <p style="color: #718096; font-size: 13px; word-break: break-all;">
        Direct URL: <a href="${jobUrl}" style="color: #0a66c2;">${jobUrl}</a>
      </p>
      <hr style="margin-top: 24px; border: none; border-top: 1px solid #edf2f7;"/>
      <p style="color: #a0aec0; font-size: 12px; margin-bottom: 0;">Sent by SignalForge Job Assistant for Prathamesh Taware</p>
    </div>
  `;

  try {
    await t.sendMail({
      from: `"SignalForge Job Assistant" <${GMAIL_USER}>`,
      to: targetEmail,
      subject,
      html,
    });
    console.log(`[mailer] Successfully emailed external application link for "${jobTitle}" at ${company} to ${targetEmail}`);
    return true;
  } catch (err) {
    console.warn(`[mailer] Failed to send email to ${targetEmail}: ${err.message}`);
    return false;
  }
}

/**
 * Send an application notification email.
 * @param {object} opts
 * @param {string} opts.platform   - e.g. 'Naukri', 'LinkedIn', 'Indeed', 'Wellfound'
 * @param {string} opts.jobTitle   - Job title applied for
 * @param {string} opts.company    - Company name
 * @param {string} [opts.jobUrl]   - URL of the job listing (optional)
 * @param {string} [opts.screenshotPath] - Path to screenshot file (optional)
 * @param {boolean} [opts.dryRun]  - Whether this was a dry run
 */
async function sendApplicationEmail({ platform, jobTitle, company, jobUrl = '', screenshotPath = '', dryRun = false }) {
  const t = getTransporter();
  if (!t) {
    // Silently skip if not configured
    return;
  }

  const subject = dryRun
    ? `[DRY-RUN] Application prepared: ${jobTitle} at ${company} (${platform})`
    : `Applied: ${jobTitle} at ${company} (${platform})`;

  const appliedAt = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: ${dryRun ? '#f0a500' : '#2ecc71'};">
        ${dryRun ? '[DRY-RUN] Application Prepared' : 'Application Submitted'}
      </h2>
      <table style="width:100%; border-collapse: collapse;">
        <tr><td style="padding:8px; font-weight:bold; width:140px;">Platform</td><td style="padding:8px;">${platform}</td></tr>
        <tr style="background:#f9f9f9;"><td style="padding:8px; font-weight:bold;">Job Title</td><td style="padding:8px;">${jobTitle}</td></tr>
        <tr><td style="padding:8px; font-weight:bold;">Company</td><td style="padding:8px;">${company}</td></tr>
        <tr style="background:#f9f9f9;"><td style="padding:8px; font-weight:bold;">Applied At</td><td style="padding:8px;">${appliedAt}</td></tr>
        ${jobUrl ? `<tr><td style="padding:8px; font-weight:bold;">Job URL</td><td style="padding:8px;"><a href="${jobUrl}">${jobUrl}</a></td></tr>` : ''}
      </table>
      ${screenshotPath ? `<p style="margin-top:16px; color:#666;">Screenshot proof attached.</p>` : ''}
      <hr style="margin-top:24px; border:none; border-top:1px solid #eee;"/>
      <p style="color:#999; font-size:12px;">Sent by SignalForge Job Assistant</p>
    </div>
  `;

  const mailOptions = {
    from: `"Auto-Apply Bot" <${GMAIL_USER}>`,
    to: NOTIFY_EMAIL,
    subject,
    html,
    attachments: screenshotPath && fs.existsSync(screenshotPath)
      ? [{ filename: path.basename(screenshotPath), path: screenshotPath }]
      : [],
  };

  try {
    await t.sendMail(mailOptions);
  } catch (err) {
    // Don't crash the apply script if email fails
    console.warn(`[mailer] Email send failed: ${err.message}`);
  }
}

/**
 * Send a session summary email after all applications in a run.
 * @param {object} opts
 * @param {string} opts.platform
 * @param {number} opts.appliedCount
 * @param {number} opts.skippedCount
 * @param {Array<{title:string, company:string, url?:string}>} opts.applications
 * @param {Array<{title:string, company:string, url?:string}>} [opts.externalJobs]
 */
async function sendSummaryEmail({ platform, appliedCount, skippedCount = 0, applications = [], externalJobs = [] }) {
  const t = getTransporter();
  if (!t) return;

  const subject = `Auto-Apply Summary: ${appliedCount} applied, ${externalJobs.length} external links on ${platform}`;
  const appliedAt = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

  const rows = applications.map(({ title, company, url }) =>
    `<tr>
      <td style="padding:6px; border-bottom:1px solid #eee;">${title}</td>
      <td style="padding:6px; border-bottom:1px solid #eee;">${company}</td>
      <td style="padding:6px; border-bottom:1px solid #eee;">${url ? `<a href="${url}">View Job</a>` : '-'}</td>
    </tr>`
  ).join('');

  const extRows = externalJobs.map(({ title, company, url }) =>
    `<tr>
      <td style="padding:6px; border-bottom:1px solid #eee;">${title}</td>
      <td style="padding:6px; border-bottom:1px solid #eee;">${company}</td>
      <td style="padding:6px; border-bottom:1px solid #eee;">${url ? `<a href="${url}">Open Link</a>` : '-'}</td>
    </tr>`
  ).join('');

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #3498db;">📋 Auto-Apply Session Summary — ${platform}</h2>
      <table style="width:100%; border-collapse: collapse;">
        <tr><td style="padding:8px; font-weight:bold;">Platform</td><td style="padding:8px;">${platform}</td></tr>
        <tr style="background:#f9f9f9;"><td style="padding:8px; font-weight:bold;">Easy Apply Submitted</td><td style="padding:8px; color:#2ecc71; font-weight:bold;">${appliedCount}</td></tr>
        <tr><td style="padding:8px; font-weight:bold;">External Links Emailed</td><td style="padding:8px; color:#0a66c2; font-weight:bold;">${externalJobs.length}</td></tr>
        <tr style="background:#f9f9f9;"><td style="padding:8px; font-weight:bold;">Skipped</td><td style="padding:8px;">${skippedCount}</td></tr>
        <tr><td style="padding:8px; font-weight:bold;">Completed At</td><td style="padding:8px;">${appliedAt}</td></tr>
      </table>
      ${applications.length > 0 ? `
        <h3 style="margin-top:24px; color:#2ecc71;">Easy Apply Submissions:</h3>
        <table style="width:100%; border-collapse: collapse; margin-top:8px;">
          <tr style="background:#2ecc71; color:white;">
            <th style="padding:8px; text-align:left;">Job Title</th>
            <th style="padding:8px; text-align:left;">Company</th>
            <th style="padding:8px; text-align:left;">Link</th>
          </tr>
          ${rows}
        </table>
      ` : ''}
      ${externalJobs.length > 0 ? `
        <h3 style="margin-top:24px; color:#0a66c2;">External Applications (Links Sent):</h3>
        <table style="width:100%; border-collapse: collapse; margin-top:8px;">
          <tr style="background:#0a66c2; color:white;">
            <th style="padding:8px; text-align:left;">Job Title</th>
            <th style="padding:8px; text-align:left;">Company</th>
            <th style="padding:8px; text-align:left;">Link</th>
          </tr>
          ${extRows}
        </table>
      ` : ''}
      <hr style="margin-top:24px; border:none; border-top:1px solid #eee;"/>
      <p style="color:#999; font-size:12px;">Sent by your SignalForge Auto-Apply Bot</p>
    </div>
  `;

  try {
    await t.sendMail({
      from: `"Auto-Apply Bot" <${GMAIL_USER}>`,
      to: NOTIFY_EMAIL,
      subject,
      html,
    });
  } catch (err) {
    console.warn(`[mailer] Summary email send failed: ${err.message}`);
  }
}

module.exports = { sendApplicationEmail, sendSummaryEmail, sendExternalJobEmail };
