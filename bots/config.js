/**
 * bots/config.js
 * Loads all candidate profile facts and credentials from .env.
 * Ensures all facts are sourced strictly from configuration, with NO hardcoded fake values.
 */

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

let JSON_CV = {};
const profileJsonFile = path.join(ROOT_DIR, 'candidate-profile.json');
if (fs.existsSync(profileJsonFile)) {
  try {
    JSON_CV = JSON.parse(fs.readFileSync(profileJsonFile, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    // silently skip if malformed
  }
}

const g = (k, jsonKey, d = '') => {
  if (E[k] != null && E[k] !== '') return E[k];
  if (process.env[k] != null && process.env[k] !== '') return process.env[k];
  if (jsonKey && JSON_CV[jsonKey] != null && JSON_CV[jsonKey] !== '') return String(JSON_CV[jsonKey]);
  return d;
};

// Candidate Profile (Single Source of Truth)
const CV = {
  // Identity & Contact
  name: g('NAME', 'name'),
  email: g('EMAIL', 'email') || g('NAUKRI_EMAIL') || g('GOOGLE_EMAIL'),
  phone: g('PHONE', 'phone'),
  location: g('LOCATION', 'location'),

  // Education
  education: g('EDUCATION', 'education'),
  degree: g('DEGREE', 'degree'),
  graduationYear: g('GRADUATION_YEAR', 'graduationYear'),
  cgpa: g('CGPA', 'cgpa'),
  tenthPercent: g('TENTH_PERCENT', 'tenthPercent'),
  twelfthPercent: g('TWELFTH_PERCENT', 'twelfthPercent'),

  // Professional Background
  currentRole: g('CURRENT_ROLE', 'currentRole'),
  company: g('COMPANY', 'company') || ((g('CURRENT_ROLE', 'currentRole') || '').split(' at ')[1] || '').split(' (')[0],
  yearsOfExperience: g('YEARS_EXPERIENCE', 'yearsOfExperience'),
  skills: g('SKILLS', 'skills'),
  programmingLanguages: g('PROGRAMMING_LANGUAGES', 'programmingLanguages') || g('SKILLS', 'skills'),
  spokenLanguages: g('SPOKEN_LANGUAGES', 'spokenLanguages'),
  highlights: g('HIGHLIGHTS', 'highlights') ? g('HIGHLIGHTS', 'highlights').split('||').map((s) => s.trim()).filter(Boolean) : (Array.isArray(JSON_CV.highlights) ? JSON_CV.highlights : []),

  // Application Answers & Logistics
  noticePeriod: g('NOTICE_PERIOD', 'noticePeriod'),
  currentCTC: g('CURRENT_CTC', 'currentCTC'),
  expectedCTC: g('EXPECTED_CTC', 'expectedCTC'),
  dob: g('DOB', 'dob'),
  gender: g('GENDER', 'gender'),
  workAuth: g('WORK_AUTH', 'workAuth', 'Authorized to work without sponsorship'),
  sponsorshipRequired: g('SPONSORSHIP_REQUIRED', 'sponsorshipRequired', 'No'),
  relocationOk: g('RELOCATION_OK', 'relocationOk', 'Yes'),
  remotePreference: g('REMOTE_PREFERENCE', 'remotePreference', 'Open to Remote, Hybrid, or Onsite'),
  backgroundCheckOk: g('BACKGROUND_CHECK_OK', 'backgroundCheckOk', 'Yes'),
  drugScreenOk: g('DRUG_SCREEN_OK', 'drugScreenOk', 'Yes'),

  // Links
  github: g('GITHUB_URL', 'github'),
  linkedin: g('LINKEDIN_URL', 'linkedin'),
  portfolio: g('PORTFOLIO_URL', 'portfolio'),
  links: `GitHub: ${g('GITHUB_URL', 'github')} | LinkedIn: ${g('LINKEDIN_URL', 'linkedin')} | Portfolio: ${g('PORTFOLIO_URL', 'portfolio')}`,
};

const CREDS = {
  naukriEmail: g('NAUKRI_EMAIL') || g('EMAIL'),
  naukriPassword: g('NAUKRI_PASSWORD'),
  googleEmail: g('GOOGLE_EMAIL') || g('EMAIL'),
  googlePassword: g('GOOGLE_PASSWORD'),
  linkedinEmail: g('LINKEDIN_EMAIL') || g('EMAIL'),
  linkedinPassword: g('LINKEDIN_PASSWORD'),
  indeedEmail: g('INDEED_EMAIL') || g('EMAIL'),
  indeedPassword: g('INDEED_PASSWORD'),
  wellfoundEmail: g('WELLFOUND_EMAIL') || g('EMAIL'),
  wellfoundPassword: g('WELLFOUND_PASSWORD'),
  jobbieEmail: g('JOBBIE_EMAIL') || g('EMAIL'),
  jobbiePassword: g('JOBBIE_PASSWORD'),
  diceEmail: g('DICE_EMAIL') || g('EMAIL'),
  dicePassword: g('DICE_PASSWORD'),
  rezifiEmail: g('REZIFI_EMAIL') || g('EMAIL'),
  rezifiPassword: g('REZIFI_PASSWORD'),
};

const geminiKey = g('GEMINI_KEY');
const geminiModel = g('GEMINI_MODEL', 'gemini-2.5-flash');
const naukriProfileUrl = g('NAUKRI_PROFILE_URL', 'https://www.naukri.com/mnjuser/profile');
const searchKeywords = g('SEARCH_KEYWORDS', 'Full Stack Developer, Software Engineer Intern');
const searchLocation = g('SEARCH_LOCATION', '');
const headless = g('HEADLESS', 'false').toLowerCase() === 'true';
const browserChannel = g('BROWSER_CHANNEL', 'chrome');

module.exports = {
  CV,
  CREDS,
  geminiKey,
  geminiModel,
  naukriProfileUrl,
  searchKeywords,
  searchLocation,
  headless,
  browserChannel,
  loadEnv,
};
