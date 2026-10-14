/**
 * tests/server.test.js
 * End-to-end integration tests for Dashboard HTTP & SSE server.
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { server, listenOnPort } = require('../server.js');

describe('Server API Endpoints Integration Suite', () => {
  const TEST_PORT = 3199;
  const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

  before(async () => {
    process.env.TESTING = 'true';
    await new Promise((resolve) => {
      listenOnPort(TEST_PORT, resolve);
    });
  });

  after(() => {
    try {
      server.close();
    } catch {}
  });

  test('GET /api/status returns online status and system metadata', async () => {
    const res = await fetch(`${BASE_URL}/api/status`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, 'online');
    assert.ok(data.googleEmail !== undefined);
  });

  test('GET /api/analytics returns response rate and lifecycle funnel', async () => {
    const res = await fetch(`${BASE_URL}/api/analytics`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.metrics, 'Metrics object must be present');
    assert.ok(typeof data.metrics.responseRate === 'number');
    assert.ok(typeof data.metrics.interviewRate === 'number');
    assert.ok(data.metrics.funnel !== undefined);
  });

  test('GET /api/applications returns normalized applications list', async () => {
    const res = await fetch(`${BASE_URL}/api/applications`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.applications));
    assert.ok(data.total >= 0);
  });

  test('GET /api/jobs/sample returns ranked opportunities with match scores', async () => {
    const res = await fetch(`${BASE_URL}/api/jobs/sample`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.count > 0);
    assert.ok(Array.isArray(data.jobs));
    const first = data.jobs[0];
    assert.ok(typeof first.matchScore === 'number');
    assert.ok(first.rating !== undefined);
  });

  test('POST /api/jobs/rank calculates match score for a custom job listing', async () => {
    const testJob = {
      title: 'Full Stack Engineer Intern',
      company: 'Antigravity AI',
      description: 'Hands-on development with React, Node.js, and TypeScript. Remote friendly.',
      skills: 'React, Node.js, TypeScript',
    };

    const res = await fetch(`${BASE_URL}/api/jobs/rank`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job: testJob }),
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.count, 1);
    const scored = data.jobs[0];
    assert.ok(scored.matchScore >= 60, `Expected score >= 60, got ${scored.matchScore}`);
    assert.ok(scored.matchingSkills.includes('react'));
  });

  test('GET /api/env never leaks passwords or secret tokens over the wire', async () => {
    const res = await fetch(`${BASE_URL}/api/env`);
    assert.equal(res.status, 200);
    const data = await res.json();
    
    // Passwords must be empty strings with boolean flags
    if (data.NAUKRI_PASSWORD !== undefined) {
      assert.equal(data.NAUKRI_PASSWORD, '', 'Raw password must not be exposed');
    }
    if (data.LINKEDIN_PASSWORD !== undefined) {
      assert.equal(data.LINKEDIN_PASSWORD, '', 'Raw password must not be exposed');
    }
    if (data.GEMINI_KEY !== undefined) {
      assert.equal(data.GEMINI_KEY, '', 'Raw API key must not be exposed');
    }
  });

  test('GET static files (index.html, style.css, favicon.svg) return 200 with proper MIME types', async () => {
    const resHtml = await fetch(`${BASE_URL}/`);
    assert.equal(resHtml.status, 200);
    assert.ok(resHtml.headers.get('content-type').includes('text/html'));

    const resFavicon = await fetch(`${BASE_URL}/favicon.svg`);
    assert.equal(resFavicon.status, 200);
    assert.ok(resFavicon.headers.get('content-type').includes('image/svg+xml'));

    const resCss = await fetch(`${BASE_URL}/style.css`);
    assert.equal(resCss.status, 200);
    assert.ok(resCss.headers.get('content-type').includes('text/css'));
  });
});
