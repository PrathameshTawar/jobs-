/**
 * pace.js — Rate limiting and quality filter utilities.
 *
 * 1) rateLimitCooldown(): Respectful request throttling between job views/actions
 *    to prevent overwhelming platform servers and respect rate limits.
 *
 * 2) isUnpaid(): Quality filter that rejects unpaid/volunteer listings and ₹0 stipends
 *    to prioritize legitimate paid opportunities.
 *
 * Usage:
 *   const { rateLimitCooldown, isUnpaid } = require('./pace');
 *   await rateLimitCooldown(log, 'review completed');
 *   if (isUnpaid(description)) { ...skip... }
 */

// ---- Rate Limiting & Cooldown ---------------------------------------------
const MIN_DELAY_MS = 15000;  // 15s standard cooldown
const MAX_DELAY_MS = 30000;  // 30s max cooldown

/**
 * Throttle requests to respect server load and platform rate limits.
 * @param {Function} [log]  Logger callback
 * @param {string} [label]  Context label for log message
 * @returns {Promise<number>} Milliseconds waited
 */
async function rateLimitCooldown(log, label = '') {
  const ms = Math.floor(MIN_DELAY_MS + Math.random() * (MAX_DELAY_MS - MIN_DELAY_MS));
  const secs = Math.round(ms / 1000);
  const suffix = label ? ` after ${label}` : '';
  if (typeof log === 'function') log(`[rate-limit] cooling down ${secs}s${suffix}...`);
  await new Promise((r) => setTimeout(r, ms));
  return ms;
}

// Backward-compatible alias
const pace = rateLimitCooldown;

// ---- paid-only filter ---------------------------------------------------
const UNPAID_PATTERNS = [
  /\bunpaid\b/i,
  /\bno[\s-]?stipend\b/i,
  /\bwithout[\s-]?stipend\b/i,
  /\bzero[\s-]?stipend\b/i,
  /\bnon[\s-]?paid\b/i,
  /\bnot[\s-]?paid\b/i,
  /\bno\s+pay(?:ment)?\b/i,
  /\bvolunteer\b/i,
  /\bexposure\s+only\b/i,
  /\bcertificate\s+only\b/i,
  /\bfor\s+exposure\b/i,
  /\bacademic\s+credit\b/i,
  /\bstipend\s*(?:is\s*)?(?:not\s+)?(?:applicable|provided|offered)?\s*[:\-–]?\s*(unpaid|nil|none|n\/a|na|zero)\b/i,
  // Zero-amount stipend, either order: "Stipend: 0" / "₹0 stipend".
  // (?<![\d.,]) ensures the 0 is a STANDALONE zero — otherwise the trailing
  // 0 of "15000" would match and we'd wrongly skip paid listings.
  /(?:\bstipend\b|\bsalary\b)[^\n]{0,30}?(?<![\d.,])0(?![\d.])/i,
  /(?<![\d.,])0(?![\d.])[^\n]{0,30}?\bstipend\b/i,
  /\b(?<![\d.,])0(?![\d.])\s*(?:\/\s*month|per\s+month)?\s*stipend\b/i,
];

/**
 * True when the text describes an unpaid / no-stipend internship.
 * @param {string} text  title + card text + (ideally) full description
 */
function isUnpaid(text) {
  const t = String(text || '');
  if (!t) return false;
  return UNPAID_PATTERNS.some((re) => re.test(t));
}

module.exports = { pace, isUnpaid, MIN_DELAY_MS, MAX_DELAY_MS };
