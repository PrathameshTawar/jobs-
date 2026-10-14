/**
 * server/matcher.js
 * Intelligent Job Opportunity Matcher & Ranking Engine.
 *
 * Capabilities:
 * 1. Rejection Filtering: Detects and filters out unpaid roles, ₹0 stipends, and volunteer postings.
 * 2. Deduplication: Identifies duplicate postings across platforms using normalized entity keys.
 * 3. Skill & Relevance Scoring (0-100):
 *    - Technical skill overlap (matching vs. missing skills)
 *    - Role & seniority relevance
 *    - Location & remote preference compatibility
 * 4. Human-in-the-Loop Explanations: Clear, actionable breakdowns for each opportunity.
 */

const { isUnpaid } = require('../bots/pace');

// Curated tech skills vocabulary for extraction
const KNOWN_TECH_KEYWORDS = [
  'javascript', 'typescript', 'python', 'java', 'c++', 'c#', 'golang', 'rust', 'ruby', 'php',
  'react', 'react.js', 'react native', 'next.js', 'vue', 'vue.js', 'angular', 'svelte',
  'node.js', 'express', 'express.js', 'fastapi', 'django', 'flask', 'spring boot', 'nest.js',
  'sql', 'postgresql', 'postgres', 'mysql', 'mongodb', 'redis', 'sqlite', 'elasticsearch',
  'docker', 'kubernetes', 'aws', 'gcp', 'azure', 'ci/cd', 'git', 'linux', 'graphql', 'rest',
  'html', 'css', 'tailwind', 'redux', 'prisma', 'orm'
];

/**
 * Normalize text for semantic token comparison.
 */
function tokenize(text) {
  if (!text || typeof text !== 'string') return new Set();
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9#+.]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1)
  );
}

/**
 * Extract technical skills mentioned in text.
 */
function extractTechSkills(text) {
  if (!text) return [];
  const lower = String(text).toLowerCase();
  const matched = [];
  for (const kw of KNOWN_TECH_KEYWORDS) {
    // Word boundary check (handling characters like +, #, .)
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
    if (regex.test(lower)) {
      matched.push(kw);
    }
  }
  return [...new Set(matched)];
}

/**
 * Generate stable deduplication key for a job posting.
 */
function generateDedupeKey(company, role) {
  const normCo = String(company || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const normRole = String(role || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return `${normCo}::${normRole}`;
}

/**
 * Calculate match score for a job posting against candidate profile facts.
 * @param {object} job - Job object with { title, company, description, skills, salary, location }
 * @param {object} cv - Candidate CV object
 * @returns {object} Score breakdown and recommendation
 */
function scoreJob(job, cv = {}) {
  const fullText = `${job.title || ''} ${job.role || ''} ${job.company || ''} ${job.skills || ''} ${job.description || ''} ${job.salary || ''}`;
  
  // 1. Unpaid Check
  const unpaid = isUnpaid(fullText);
  if (unpaid) {
    return {
      score: 0,
      rating: 'Rejected (Unpaid)',
      unpaid: true,
      reason: 'Listing flagged as unpaid, zero-stipend, or volunteer work.',
      matchingSkills: [],
      missingSkills: [],
    };
  }

  // 2. Candidate Skills Extraction
  const candidateSkills = extractTechSkills(`${cv.skills || ''} ${cv.programmingLanguages || ''}`);
  const candidateSet = new Set(candidateSkills.map((s) => s.toLowerCase()));

  // 3. Job Skills Extraction
  const jobSkills = extractTechSkills(fullText);
  const matchingSkills = [];
  const missingSkills = [];

  for (const s of jobSkills) {
    if (candidateSet.has(s.toLowerCase())) {
      matchingSkills.push(s);
    } else {
      missingSkills.push(s);
    }
  }

  // Skill Score (0 to 50 points)
  let skillScore = 0;
  if (jobSkills.length > 0) {
    const ratio = matchingSkills.length / jobSkills.length;
    skillScore = Math.round(ratio * 50);
  } else if (candidateSkills.length > 0) {
    // If job didn't explicitly list skills, give baseline score based on candidate skills mentioned
    const overlap = candidateSkills.filter((s) => fullText.toLowerCase().includes(s.toLowerCase()));
    skillScore = Math.min(35, overlap.length * 8);
  }

  // 4. Role & Seniority Relevance (0 to 30 points)
  let roleScore = 0;
  const roleTitle = (job.title || job.role || '').toLowerCase();
  
  // Target keywords
  if (/full\s*stack|software\s*engineer|web\s*developer|frontend|backend/i.test(roleTitle)) {
    roleScore += 20;
  } else if (/developer|engineer|programmer/i.test(roleTitle)) {
    roleScore += 12;
  }

  // Experience level fit
  const isCandidateJunior = parseInt(cv.yearsOfExperience || '1', 10) <= 2;
  if (isCandidateJunior) {
    if (/intern|internship|trainee|fresher|junior|associate|entry/i.test(roleTitle) || /intern/i.test(fullText)) {
      roleScore += 10;
    } else if (/senior|lead|staff|principal|manager|architect/i.test(roleTitle)) {
      roleScore -= 15; // Mismatch for entry-level candidate
    } else {
      roleScore += 5; // Mid/regular title
    }
  }
  roleScore = Math.max(0, Math.min(30, roleScore));

  // 5. Location & Work Mode Fit (0 to 20 points)
  let locationScore = 10; // baseline
  const locText = `${job.location || ''} ${fullText}`.toLowerCase();
  const candLoc = (cv.location || '').toLowerCase();

  if (/remote|work\s*from\s*home|wfh/i.test(locText)) {
    locationScore = 20;
  } else if (candLoc && locText.includes(candLoc.split(',')[0].trim().toLowerCase())) {
    locationScore = 20;
  } else if (/hybrid/i.test(locText)) {
    locationScore = 15;
  }

  const totalScore = Math.max(0, Math.min(100, skillScore + roleScore + locationScore));

  let rating = 'Low Match';
  if (totalScore >= 80) rating = 'Strong Match';
  else if (totalScore >= 60) rating = 'Good Match';
  else if (totalScore >= 40) rating = 'Moderate Match';

  return {
    score: totalScore,
    rating,
    unpaid: false,
    matchingSkills,
    missingSkills,
    breakdown: {
      skillScore,
      roleScore,
      locationScore,
    },
  };
}

/**
 * Filter, score, deduplicate, and rank a batch of job postings.
 * @param {Array<object>} jobs - List of raw job postings
 * @param {object} cv - Candidate CV object
 * @returns {Array<object>} Ranked and enriched job list
 */
function rankJobs(jobs = [], cv = {}) {
  const seenKeys = new Set();
  const ranked = [];

  for (const job of jobs) {
    const dedupeKey = generateDedupeKey(job.company, job.title || job.role);
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const match = scoreJob(job, cv);
    ranked.push({
      ...job,
      dedupeKey,
      matchScore: match.score,
      rating: match.rating,
      isUnpaid: match.unpaid,
      matchingSkills: match.matchingSkills,
      missingSkills: match.missingSkills,
      breakdown: match.breakdown,
    });
  }

  // Sort descending by match score
  ranked.sort((a, b) => b.matchScore - a.matchScore);
  return ranked;
}

module.exports = {
  scoreJob,
  rankJobs,
  generateDedupeKey,
  extractTechSkills,
};
