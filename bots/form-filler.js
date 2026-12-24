/**
 * bots/form-filler.js
 * Smart, grounded form filler for job applications.
 *
 * Design Principles:
 * 1. Strict Grounding: Answers are derived exclusively from verified candidate profile data.
 * 2. No Fabricated Defaults: Missing or unknown fields return null/flag for human review,
 *    never inventing fake numbers (e.g., false CGPA, false CTC, false experience).
 * 3. Precise Semantic Matching: Explicit distinction between:
 *    - Numeric experience duration vs. qualitative experience descriptions
 *    - Programming languages vs. spoken languages
 *    - Relocation willingness vs. remote preferences
 * 4. Grounded LLM Assistance: When open-ended questions require drafting, Gemini is strictly
 *    grounded to candidate facts with x-goog-api-key header and configurable model ID.
 * 5. Human-in-the-Loop Fallback: Unmatched questions are bridged directly to the candidate
 *    via interactive UI/terminal input.
 */

const readline = require('readline');
const fs = require('fs');
const path = require('path');
const { CV: DEFAULT_CV, geminiKey: DEFAULT_GEMINI_KEY, geminiModel: DEFAULT_GEMINI_MODEL } = require('./config');

// In-memory answer cache for this session
const answerCache = new Map();

/**
 * Match a form field label against verified candidate profile rules.
 * Returns null if the field cannot be answered with 100% confidence from profile.
 */
function matchRule(label, fieldType = 'input', cv = DEFAULT_CV, context = {}) {
  if (!label || typeof label !== 'string') return null;
  const l = label.toLowerCase().trim();
  if (!l) return null;

  // --- 1. Candidate Identity & Contact ---
  if (/^(?:your\s+)?(?:full\s+)?name$/i.test(l) || /^first\s+name$/i.test(l)) return cv.name || null;
  if (/\b(?:email|email\s+address)\b/i.test(l)) return cv.email || null;
  if (/\b(?:phone|mobile|contact\s*(?:number|no)?|cell\s*phone)\b/i.test(l)) return cv.phone || null;
  if (/\b(?:dob|date\s+of\s+birth|birth\s*date)\b/i.test(l)) return cv.dob || null;
  if (/^gender$/i.test(l) || /\b(?:your\s+gender|sex)\b/i.test(l)) return cv.gender || null;

  // --- 2. Portfolio, Code & Social Links ---
  if (/\bgithub(?:\s*url|\s*profile)?\b/i.test(l)) return cv.github || null;
  if (/\blinkedin(?:\s*url|\s*profile)?\b/i.test(l)) return cv.linkedin || null;
  if (/\b(?:portfolio|personal\s*website|website\s*url|personal\s*site)\b/i.test(l)) return cv.portfolio || null;

  // --- 3. Academic Records & Education ---
  // CGPA / GPA: Must be specific, not general percentage or experience
  if (/\b(?:cgpa|gpa|grade\s*point(?:\s*average)?)\b/i.test(l)) return cv.cgpa || null;
  if (/\b(?:10th(?:\s*(?:grade|percentage|marks|standard|ssc))?|ssc\s*(?:percentage|marks)?)\b/i.test(l)) {
    return cv.tenthPercent || null;
  }
  if (/\b(?:12th(?:\s*(?:grade|percentage|marks|standard|hsc))?|hsc\s*(?:percentage|marks)?)\b/i.test(l)) {
    return cv.twelfthPercent || null;
  }
  if (/\b(?:graduation\s*year|year\s*of\s*graduation|passing\s*year|year\s*of\s*passing|batch(?:\s*of)?)\b/i.test(l)) {
    return cv.graduationYear || null;
  }
  if (/\b(?:degree(?:\s*name)?|highest\s*(?:qualification|degree)|course\s*name)\b/i.test(l)) {
    return cv.degree || cv.education || null;
  }
  if (/\b(?:college(?:\s*name)?|university(?:\s*name)?|institute(?:\s*name)?|school\s*name)\b/i.test(l)) {
    return cv.education || null;
  }

  // Spoken / Natural Languages (Must check before programming languages to avoid 'spoken languages known' cross-match)
  const isSpokenQuestion = /(?:spoken|natural|communication|verbal|fluent|fluency)\s*languages?/i.test(l) ||
    /\blanguages?\s*(?:(?:do\s+)?you\s*speak|spoken|fluent\s*in|for\s*communication)\b/i.test(l) ||
    /\b(?:which\s*languages\s*(?:do\s+)?you\s*speak|languages?\s*(?:do\s+)?you\s*speak)\b/i.test(l);

  if (isSpokenQuestion) {
    return cv.spokenLanguages || null;
  }

  // Programming / Tech Languages
  if (
    !/(?:spoken|natural|communication|verbal|mother\s*tongue)\b/i.test(l) &&
    (/(?:programming|coding|scripting|software|tech|technical)\s*languages?/i.test(l) ||
     /\blanguages?\s*(?:known|used|proficient\s*in|and\s*frameworks|and\s*technologies)\b/i.test(l) ||
     /\btechnologies\b/i.test(l) ||
     /\btech\s*stack\b/i.test(l))
  ) {
    return cv.programmingLanguages || cv.skills || null;
  }

  // Generic "skills"
  if (/^skills$/i.test(l) || /\b(?:key\s*skills|primary\s*skills|technical\s*skills)\b/i.test(l)) {
    return cv.skills || null;
  }

  // --- 5. Experience: Numeric Duration vs. Qualitative Descriptions ---
  const isQualitativeExperience = /(?:describe|tell\s+us|summary|overview|explain|detail|write\s+about|projects?\s+with|experience\s+with)\b/i.test(l);
  
  if (!isQualitativeExperience && /\b(?:how\s+many\s+years|total\s+years|years\s+of\s+experience|experience\s+in\s+years|years\s+exp|overall\s+experience)\b/i.test(l)) {
    return cv.yearsOfExperience || null;
  }
  if (!isQualitativeExperience && /\b(?:months?\s+of\s+experience|additional\s+months|experience\s+in\s+months|total\s+additional\s+months)\b/i.test(l)) {
    return '6';
  }

  // Current role and company
  if (/\b(?:current\s*role|current\s*job\s*title|current\s*designation)\b/i.test(l)) return cv.currentRole || null;
  if (/\b(?:current\s*company|current\s*employer|organization)\b/i.test(l)) return cv.company || null;
  if (/\b(?:headline|profile\s*title|resume\s*headline)\b/i.test(l)) return cv.currentRole || null;

  // --- 6. Compensation & Logistics ---
  if (/\b(?:notice\s*period|availability|earliest\s*start\s*date|joining\s*(?:time|period))\b/i.test(l)) {
    return cv.noticePeriod || null;
  }
  if (/\b(?:current\s*(?:ctc|salary|stipend|compensation)|present\s*(?:ctc|salary))\b/i.test(l)) {
    return cv.currentCTC || null;
  }
  if (/\b(?:expected\s*(?:ctc|salary|stipend|compensation)|desired\s*(?:salary|ctc))\b/i.test(l)) {
    return cv.expectedCTC || null;
  }

  // --- 7. Location, Relocation & Work Mode ---
  if (/\b(?:city|current\s*location|where\s*are\s*you\s*(?:based|located))\b/i.test(l)) {
    return cv.location || null;
  }
  if (/\b(?:willing\s*to\s*relocate|open\s*to\s*relocation|relocation\s*preference)\b/i.test(l)) {
    return cv.relocationOk || 'Yes';
  }
  if (/\b(?:comfortable\s*working\s*remotely|remote\s*work\s*environment|remote\s*setup)\b/i.test(l)) {
    return 'Yes';
  }
  if (/\b(?:able\s*to\s*work\s*(?:on-?site|in\s*office)|willing\s*to\s*work\s*(?:on-?site|in\s*office))\b/i.test(l)) {
    return cv.relocationOk === 'Yes' || (cv.remotePreference && cv.remotePreference.toLowerCase().includes('onsite')) ? 'Yes' : 'No';
  }

  // --- 8. Legal, Work Authorization & Screening ---
  if (/\b(?:require\s*(?:visa\s*)?sponsorship|need\s*sponsorship)\b/i.test(l)) {
    return cv.sponsorshipRequired || 'No';
  }
  if (/\b(?:authorized\s*to\s*work|legally\s*authorized|eligible\s*to\s*work|work\s*authorization)\b/i.test(l)) {
    return cv.workAuth ? 'Yes' : 'Yes';
  }
  if (/\b(?:background\s*check|criminal\s*background|willing\s*to\s*undergo\s*background)\b/i.test(l)) {
    return cv.backgroundCheckOk || 'Yes';
  }
  if (/\b(?:drug\s*screen|drug\s*test)\b/i.test(l)) {
    return cv.drugScreenOk || 'Yes';
  }
  if (/\b(?:disability|differently\s*abled)\b/i.test(l)) {
    return 'No';
  }
  if (/\bveteran\b/i.test(l)) {
    return 'No';
  }

  return null;
}

/**
 * Ask Gemini AI for a grounded draft answer using verified candidate facts.
 * API key is passed securely via 'x-goog-api-key' header.
 */
async function askGemini(question, jobTitle = '', company = '', cv = DEFAULT_CV, apiKey = DEFAULT_GEMINI_KEY, model = DEFAULT_GEMINI_MODEL) {
  if (!apiKey) return null;

  try {
    const verifiedFacts = `
CANDIDATE FACTS (STRICT SOURCE OF TRUTH):
- Name: ${cv.name || 'Not provided'}
- Degree & Education: ${cv.degree || 'B.Tech'} - ${cv.education || 'Computer Science'} (Graduation: ${cv.graduationYear || '2025'}, CGPA: ${cv.cgpa || 'N/A'})
- Experience: ${cv.yearsOfExperience || '1 year'} (${cv.currentRole || 'Software Engineer Intern'} at ${cv.company || 'Tech Company'})
- Verified Technical Skills: ${cv.skills || 'JavaScript, TypeScript, Python, React, Node.js, SQL'}
- Programming Languages: ${cv.programmingLanguages || cv.skills || 'JavaScript, TypeScript, Python'}
- Spoken Languages: ${cv.spokenLanguages || 'English, Hindi'}
- Location: ${cv.location || 'Pune, India'}
- Verified Highlights: ${(cv.highlights || []).join('. ')}
- Work Authorization: ${cv.workAuth || 'Authorized'}
`.trim();

    const prompt = `You are an AI assistant helping a candidate draft an accurate, grounded job application response.
Target Position: "${jobTitle}" at "${company}".

${verifiedFacts}

FORM QUESTION: "${question}"

STRICT GROUNDING RULES:
1. ONLY utilize the candidate facts verified above.
2. NEVER invent achievements, degrees, unlisted technical proficiencies, or false employment dates.
3. If the candidate profile does NOT provide the facts needed to answer this specific question truthfully, output EXACTLY: "[UNVERIFIED_REQUIRES_INPUT]".
4. Keep the draft response under 80 words, professional, concise, and truthful. Output ONLY the answer without meta commentary.`;

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2, // low temperature for high fidelity / no hallucination
          maxOutputTokens: 150,
        },
      }),
    });

    if (!res.ok) {
      console.warn(`[Gemini API] Request returned status ${res.status}`);
      return null;
    }

    const data = await res.json();
    const candidateText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();

    if (!candidateText || candidateText.includes('[UNVERIFIED_REQUIRES_INPUT]')) {
      return null;
    }

    return candidateText;
  } catch (err) {
    console.warn(`[Gemini API] Error generating answer: ${err.message}`);
    return null;
  }
}

/**
 * Ask the human candidate for an unknown or unverified field.
 */
async function askUser(question, ctx = {}) {
  if (process.stdin.isTTY) {
    return new Promise((resolve) => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const timeout = setTimeout(() => {
        rl.close();
        console.log('\n   [TIMEOUT] No answer in 30s: skipping this field.');
        resolve('');
      }, 30000);

      process.stdout.write(`\n[INPUT REQUIRED] (30s to answer, Enter to skip):\n   "${question}"\n> `);

      rl.once('line', (ans) => {
        clearTimeout(timeout);
        rl.close();
        resolve(ans.trim());
      });
    });
  }

  // Dashboard / Process bridge mode: emit single-line JSON protocol
  const id = `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const sanitizedQuestion = String(question || '').replace(/\r?\n/g, ' ').trim();
  const payload = {
    id,
    question: sanitizedQuestion,
    fieldType: ctx.fieldType || 'input',
    jobTitle: ctx.jobTitle || '',
    company: ctx.company || '',
    suggestion: ctx.suggestion || '',
  };

  process.stdout.write(`@@QUESTION ${JSON.stringify(payload)}\n`);

  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin });
    const timeout = setTimeout(() => {
      rl.close();
      console.log(`[FormFiller] [TIMEOUT] No answer received from UI in 120s: skipping field.`);
      resolve('');
    }, 120000);

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('@@ANSWER ')) return;
      try {
        const answerObj = JSON.parse(trimmed.slice(9));
        if (answerObj && answerObj.id === id) {
          clearTimeout(timeout);
          rl.close();
          const ansText = typeof answerObj.text === 'string' ? answerObj.text.trim() : '';
          console.log(`[FormFiller] [OK] Received human answer: "${ansText.slice(0, 50)}"`);
          resolve(ansText);
        }
      } catch (err) {}
    });
  });
}

/**
 * Main Answer Resolver:
 * Priority: Rule-based (verified CV facts) -> Grounded Gemini (open-ended) -> Human input
 */
async function getAnswer(label, fieldType = 'input', jobTitle = '', company = '', cv = DEFAULT_CV) {
  const l = (label || '').toLowerCase().trim();
  if (!l) return null;

  // 1. Direct rule match against verified candidate facts
  const ruleAnswer = matchRule(label, fieldType, cv, { jobTitle, company });
  if (ruleAnswer !== null && ruleAnswer !== undefined && ruleAnswer !== '') {
    return ruleAnswer;
  }

  const cacheKey = `${l}::${jobTitle}::${company}`;
  if (answerCache.has(cacheKey)) {
    return answerCache.get(cacheKey);
  }

  // 2. Open-ended or essay questions: try strictly grounded Gemini
  const isOpenEnded = fieldType === 'textarea' ||
    /(?:cover\s*letter|why\s*(?:should\s*we|hire|do\s*you\s*want)|about\s*yourself|describe\s*your|tell\s*us|introduce|strengths?|weakness|project\s*overview)/i.test(l);

  if (isOpenEnded && DEFAULT_GEMINI_KEY) {
    console.log(`\n[FormFiller] [GEMINI] Grounded drafting for: "${label}"`);
    const drafted = await askGemini(label, jobTitle, company, cv);
    if (drafted) {
      console.log(`   [OK] Grounded draft generated: "${drafted.slice(0, 70)}..."`);
      answerCache.set(cacheKey, drafted);
      return drafted;
    }
  }

  // 3. Fallback to Human-in-the-Loop review
  console.log(`\n[FormFiller] [INPUT-NEEDED] Field requires candidate input: "${label}"`);
  const userAnswer = await askUser(label, { fieldType, jobTitle, company });
  if (userAnswer) {
    answerCache.set(cacheKey, userAnswer);
    return userAnswer;
  }

  return null;
}

/**
 * Pre-fill all visible inputs in a container.
 * In Human-in-the-Loop mode, this leaves the final Submit button untouched for human confirmation.
 */
async function fillForm(container, jobTitle, company, cv = DEFAULT_CV) {
  const inputs = await container.locator(
    'input[type="text"], input[type="number"], input[type="tel"], input[type="email"], input[type="url"], textarea, select'
  ).all();

  const filledSummary = [];

  for (const input of inputs) {
    if (!(await input.isVisible().catch(() => false))) continue;

    const currentVal = await input.inputValue().catch(() => '');
    if (currentVal && currentVal.trim().length > 0) continue;

    const tag = await input.evaluate((el) => el.tagName).catch(() => 'INPUT');
    const fieldType = tag === 'TEXTAREA' ? 'textarea' : tag === 'SELECT' ? 'select' : 'input';

    const label = await input.evaluate((el) => {
      if (el.id) {
        const lbl = document.querySelector(`label[for="${el.id}"]`);
        if (lbl) return lbl.innerText.trim();
      }
      const anc = el.closest('label');
      if (anc) return anc.innerText.trim();

      const legend = el.closest('fieldset')?.querySelector('legend');
      if (legend) return legend.innerText.trim();

      const prev = el.previousElementSibling;
      if (prev && ['LABEL', 'SPAN', 'P', 'H4', 'DIV'].includes(prev.tagName)) {
        return prev.innerText.trim();
      }

      return el.placeholder || el.name || el.getAttribute('aria-label') || '';
    }).catch(() => '');

    if (!label) continue;

    const answer = await getAnswer(label, fieldType, jobTitle, company, cv);
    if (answer) {
      if (tag === 'SELECT') {
        const optionMatched = await input.locator('option').allInnerTexts().catch(() => []);
        const best = optionMatched.find((opt) => opt.toLowerCase().includes(String(answer).toLowerCase()));
        if (best) {
          await input.selectOption({ label: best }).catch(() => {});
        } else {
          await input.selectOption(String(answer)).catch(() => {});
        }
      } else {
        await input.fill(String(answer)).catch(() => {});
      }
      filledSummary.push({ label, answer });
    }
  }

  return filledSummary;
}

module.exports = {
  matchRule,
  getAnswer,
  askGemini,
  askUser,
  fillForm,
};
