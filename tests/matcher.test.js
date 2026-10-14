/**
 * tests/matcher.test.js
 * Unit test suite for Job Matcher & Ranking Engine.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { scoreJob, rankJobs, generateDedupeKey } = require('../server/matcher');

describe('Job Matcher & Ranking Engine Suite', () => {
  const mockCV = {
    skills: 'JavaScript, TypeScript, Python, React, Node.js, SQL, Docker, FastAPI',
    programmingLanguages: 'JavaScript, TypeScript, Python, SQL',
    yearsOfExperience: '1',
    location: 'Pune, India',
    remotePreference: 'Open to Remote or Hybrid',
  };

  test('Filter: Unpaid and zero-stipend internships must be rejected with 0 score', () => {
    const unpaidJobs = [
      {
        title: 'Software Engineering Intern',
        company: 'Strix Studios',
        description: 'Unpaid internship for 3 months with certificate upon completion.',
        salary: 'Unpaid',
      },
      {
        title: 'Full Stack Web Developer Intern',
        company: 'UnQue Cloudbook',
        description: 'Gain exposure working with React and Node. No stipend provided.',
        salary: '₹0 stipend',
      },
      {
        title: 'Backend Intern',
        company: 'Volunteer Corp',
        description: 'Volunteer position for college students.',
        salary: 'N/A',
      },
    ];

    for (const job of unpaidJobs) {
      const result = scoreJob(job, mockCV);
      assert.equal(result.score, 0, `Unpaid job "${job.title}" must receive score 0.`);
      assert.equal(result.unpaid, true, `Job "${job.title}" must be flagged as unpaid.`);
      assert.match(result.rating, /Unpaid/i);
    }
  });

  test('Scoring: High-match role receives high score and extracts matching skills', () => {
    const strongJob = {
      title: 'Full Stack Developer Intern',
      company: 'HighGrowth AI',
      description: 'Looking for an enthusiastic intern with hands-on skills in React, Node.js, and TypeScript. Remote friendly.',
      skills: 'React, Node.js, TypeScript, SQL',
      salary: '₹25,000 / month',
      location: 'Remote',
    };

    const result = scoreJob(strongJob, mockCV);
    assert.ok(result.score >= 75, `Expected score >= 75, got: ${result.score}`);
    assert.equal(result.unpaid, false);
    assert.ok(result.matchingSkills.includes('react'), 'Should match React');
    assert.ok(result.matchingSkills.includes('node.js') || result.matchingSkills.includes('node'), 'Should match Node');
    assert.ok(result.matchingSkills.includes('typescript'), 'Should match TypeScript');
  });

  test('Scoring: Identifies missing skills accurately', () => {
    const jobWithMissingSkills = {
      title: 'Software Developer Intern',
      company: 'CloudOps Inc',
      description: 'Building microservices in Go and Rust with Kubernetes deployment.',
      skills: 'Go, Rust, Kubernetes, React',
      salary: '₹30,000 / month',
      location: 'Pune',
    };

    const result = scoreJob(jobWithMissingSkills, mockCV);
    assert.ok(result.missingSkills.includes('rust'), 'Should flag Rust as missing');
    assert.ok(result.missingSkills.includes('kubernetes'), 'Should flag Kubernetes as missing');
    assert.ok(result.matchingSkills.includes('react'), 'Should identify React as matching');
  });

  test('Deduplication: Duplicate listings from same company and role are pruned', () => {
    const rawJobs = [
      { title: 'Full Stack Engineer Intern', company: 'Acme Corp', salary: '₹20k' },
      { title: 'Full Stack Engineer Intern', company: 'Acme Corp', salary: '₹20k' },
      { title: 'Full Stack Engineer Intern', company: 'acme-corp', salary: '₹20k' },
      { title: 'Backend Developer Intern', company: 'Acme Corp', salary: '₹20k' },
      { title: 'Frontend Developer Intern', company: 'Beta Labs', salary: '₹25k' },
    ];

    const ranked = rankJobs(rawJobs, mockCV);
    assert.equal(ranked.length, 3, `Expected 3 unique opportunities after deduplication, got ${ranked.length}`);
  });

  test('Ranking: Outputs sorted descending by match score', () => {
    const jobs = [
      { title: 'Lead Staff Architect', company: 'BigCo', skills: 'Java, Spring Boot, AWS', salary: '40 LPA' },
      { title: 'Full Stack Developer Intern', company: 'TechLabs', skills: 'React, Node.js, TypeScript', salary: '25k/mo', location: 'Remote' },
      { title: 'Marketing Specialist', company: 'SalesOrg', skills: 'SEO, Content', salary: '15k/mo' },
    ];

    const ranked = rankJobs(jobs, mockCV);
    assert.ok(ranked[0].matchScore >= ranked[1].matchScore);
    assert.ok(ranked[1].matchScore >= ranked[2].matchScore);
    assert.equal(ranked[0].company, 'TechLabs', 'Top ranked should be the matching intern role');
  });
});
