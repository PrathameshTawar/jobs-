/**
 * Normalization helper for job applications data.
 * Fixes missing/corrupted company names, splits "Role at Company",
 * sanitizes salaries, and assigns unique stable IDs.
 */

const JUNK = new Set(['', 'company', 'apply link', 'n/a', 'undefined', 'null', 'unknown']);

function splitRole(raw) {
  if (!raw || typeof raw !== 'string') return { role: 'Application', company: '' };
  const trimmed = raw.trim();
  const m = trimmed.match(/^(.*?)\s+at\s+([^,]+)(?:,.*)?$/i);
  if (m) {
    return {
      role: m[1].trim(),
      company: m[2].trim(),
    };
  }
  return { role: trimmed, company: '' };
}

function normalizeRow(r, index = 0) {
  const parsed = splitRole(r.Role || r.role || '');
  const rawCompany = (r.Company || r.company || '').trim();
  
  let company = rawCompany;
  if (JUNK.has(rawCompany.toLowerCase())) {
    company = parsed.company || 'Direct';
  }
  if (!company) company = 'Direct';

  const role = (parsed.role && parsed.role.length > 0) ? parsed.role : (r.Role || r.role || 'Job Role').trim();
  const rawSalary = (r.Salary || r.salary || '').trim();
  const salary = (rawSalary && !JUNK.has(rawSalary.toLowerCase())) ? rawSalary : null;
  
  const rawJobLink = (r.JobLink || r.jobLink || '').trim();
  const jobLink = (rawJobLink && rawJobLink.startsWith('http')) ? rawJobLink : null;

  const date = r.Date || r.date || new Date().toISOString();
  const site = (r.Site || r.site || 'Other').trim();
  const status = (r.Status || r.status || 'applied').trim().toLowerCase();
  const notes = (r.Notes || r.notes || '').trim();
  const proofPath = r.ProofPath || r.proofPath || null;
  const skills = (r.Skills || r.skills || '').trim();

  // Create deterministic hash ID
  const hashKey = `${date}|${site}|${role}|${company}|${index}`;
  const id = `app_${Buffer.from(hashKey).toString('base64url').slice(0, 16)}`;

  return {
    id,
    date,
    site,
    role,
    company,
    salary,
    skills,
    jobLink,
    status: ['applied', 'viewed', 'interview', 'offer', 'rejected', 'ghosted'].includes(status) ? status : 'applied',
    notes,
    proofPath,
  };
}

module.exports = {
  splitRole,
  normalizeRow,
};
