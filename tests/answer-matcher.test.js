/**
 * tests/answer-matcher.test.js
 * Unit test suite for form answer matcher and grounding logic.
 * Covers all regex misfire scenarios and verifies that no false values are fabricated.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { matchRule } = require('../bots/form-filler');

describe('Answer Matcher & Rule Grounding Suite', () => {
  const mockCV = {
    name: 'Ankit Baghel',
    email: 'ankit@example.com',
    phone: '+91 9876543210',
    location: 'Pune, India',
    cgpa: '8.2',
    tenthPercent: '84',
    twelfthPercent: '82',
    degree: 'B.Tech in Computer Science',
    graduationYear: '2025',
    education: 'State Technical University',
    yearsOfExperience: '1',
    skills: 'JavaScript, TypeScript, Python, React, Node.js, SQL, Docker',
    programmingLanguages: 'JavaScript, TypeScript, Python, SQL',
    spokenLanguages: 'English, Hindi, Marathi',
    currentRole: 'Software Engineer Intern',
    company: 'ExampleTech',
    noticePeriod: '15 days',
    currentCTC: '350000',
    expectedCTC: '700000',
    dob: '15/08/2002',
    gender: 'Male',
    workAuth: 'Authorized to work without sponsorship',
    sponsorshipRequired: 'No',
    relocationOk: 'Yes',
    remotePreference: 'Open to Remote, Hybrid, or Onsite in Pune/Bangalore',
    backgroundCheckOk: 'Yes',
    drugScreenOk: 'Yes',
    github: 'https://github.com/ankitbaghel',
    linkedin: 'https://linkedin.com/in/ankitbaghel',
    portfolio: 'https://ankitbaghel.dev',
  };

  test('P0 Misfire Fix: "Describe your experience with React" must NOT return "1"', () => {
    const questions = [
      'Describe your experience with React',
      'Please tell us about your experience with Node.js and microservices',
      'Summary of experience with distributed systems',
      'Experience with Python data engineering',
      'Briefly describe your project experience',
    ];

    for (const q of questions) {
      const result = matchRule(q, 'textarea', mockCV);
      assert.notEqual(
        result,
        '1',
        `Misfire detected: Question "${q}" evaluated to numeric "1" instead of being flagged as qualitative.`
      );
      assert.equal(
        result,
        null,
        `Question "${q}" should return null from rule matcher so it can be handled by grounded LLM or candidate input.`
      );
    }
  });

  test('P0 Misfire Fix: Programming languages vs Spoken languages must never cross-match', () => {
    // Technical / Programming languages
    const techQuestions = [
      'Which programming languages are you proficient in?',
      'List programming languages you know',
      'What coding languages do you use?',
      'Technical languages and frameworks',
      'Programming languages known',
    ];

    for (const q of techQuestions) {
      const result = matchRule(q, 'input', mockCV);
      assert.equal(
        result,
        mockCV.programmingLanguages,
        `Question "${q}" should return programming languages, got: ${result}`
      );
      assert.doesNotMatch(
        result,
        /English|Hindi|Marathi/i,
        `Question "${q}" incorrectly returned spoken languages!`
      );
    }

    // Spoken / Natural languages
    const spokenQuestions = [
      'Which spoken languages are you fluent in?',
      'What languages do you speak?',
      'Spoken languages known',
      'Languages for communication',
      'Languages you speak fluently',
    ];

    for (const q of spokenQuestions) {
      const result = matchRule(q, 'input', mockCV);
      assert.equal(
        result,
        mockCV.spokenLanguages,
        `Question "${q}" should return spoken languages, got: ${result}`
      );
      assert.doesNotMatch(
        result,
        /Python|JavaScript|TypeScript|SQL/i,
        `Question "${q}" incorrectly returned programming languages!`
      );
    }
  });

  test('P0 False Value Fix: Academic records must strictly return configured profile values, never hardcoded fabrications', () => {
    // Must return 8.2 (from mockCV), NEVER hardcoded 8.5
    assert.equal(matchRule('What is your CGPA?', 'input', mockCV), '8.2');
    assert.equal(matchRule('Cumulative Grade Point Average (GPA)', 'input', mockCV), '8.2');

    // Must return 84 (from mockCV), NEVER hardcoded 85
    assert.equal(matchRule('10th Percentage / Marks', 'input', mockCV), '84');
    assert.equal(matchRule('SSC Percentage', 'input', mockCV), '84');

    // Must return 82 (from mockCV), NEVER hardcoded 80
    assert.equal(matchRule('12th Percentage / Marks', 'input', mockCV), '82');
    assert.equal(matchRule('HSC Grade Percentage', 'input', mockCV), '82');

    // Degree & graduation year
    assert.equal(matchRule('Graduation Year', 'input', mockCV), '2025');
    assert.equal(matchRule('Year of Passing', 'input', mockCV), '2025');
    assert.equal(matchRule('Degree Name', 'input', mockCV), 'B.Tech in Computer Science');
  });

  test('P0 False Value Fix: Compensation and CTC must return configured values, never hardcoded 15000', () => {
    assert.equal(matchRule('Current CTC', 'input', mockCV), '350000');
    assert.equal(matchRule('Current Salary (INR)', 'input', mockCV), '350000');
    assert.equal(matchRule('Expected CTC', 'input', mockCV), '700000');
    assert.equal(matchRule('Notice Period', 'input', mockCV), '15 days');
  });

  test('Numeric experience duration matches only when explicitly asking for number of years', () => {
    assert.equal(matchRule('Total years of experience', 'input', mockCV), '1');
    assert.equal(matchRule('How many years of experience do you have?', 'input', mockCV), '1');
    assert.equal(matchRule('Overall experience in years', 'input', mockCV), '1');
  });

  test('Work authorization, sponsorship, and relocation preferences', () => {
    assert.equal(matchRule('Do you require visa sponsorship?', 'input', mockCV), 'No');
    assert.equal(matchRule('Are you legally authorized to work in India?', 'input', mockCV), 'Yes');
    assert.equal(matchRule('Are you willing to undergo a background check?', 'input', mockCV), 'Yes');
    assert.equal(matchRule('Are you open to relocation?', 'input', mockCV), 'Yes');
  });

  test('Unknown / Unverified questions return null to protect candidate integrity', () => {
    const unknownQuestions = [
      'What is your favorite design pattern?',
      'Describe a time you resolved a conflict with a team member',
      'What is your mother tongue?',
      'Do you have a valid passport?',
      'Why do you want to join our startup instead of Big Tech?',
    ];

    for (const q of unknownQuestions) {
      const result = matchRule(q, 'textarea', mockCV);
      assert.equal(
        result,
        null,
        `Integrity violation: Question "${q}" should return null, but returned "${result}".`
      );
    }
  });

  test('Missing candidate fields return null instead of inventing placeholders', () => {
    const emptyCV = {};
    assert.equal(matchRule('CGPA', 'input', emptyCV), null);
    assert.equal(matchRule('Current CTC', 'input', emptyCV), null);
    assert.equal(matchRule('10th Marks', 'input', emptyCV), null);
    assert.equal(matchRule('12th Marks', 'input', emptyCV), null);
    assert.equal(matchRule('Years of experience', 'input', emptyCV), null);
  });
});
