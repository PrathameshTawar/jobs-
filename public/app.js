// App State
let state = {
  activeTab: 'dashboard',
  isRunning: false,
  currentTask: null,
  applications: [],
  filteredApps: [],
  appPage: 1,
  appPageSize: 10,
  targetCompanies: [],
  envData: {},
  schedulerInfo: null
};

// Initialize App
document.addEventListener('DOMContentLoaded', () => {
  setupNavigation();
  initSSE();
  fetchStatus();
  loadAnalytics();
  loadRankedOpportunities();
  fetchApplications();
  fetchTargetCompanies();
  fetchEnvConfig();
  fetchLogFileContent();

  const refreshBtn = document.getElementById('refreshDataBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      fetchStatus();
      loadAnalytics();
      fetchApplications();
      showToast('Dashboard data synchronized.', 'success');
    });
  }
});

// Navigation Setup
function setupNavigation() {
  const navItems = document.querySelectorAll('.nav-item');
  navItems.forEach(item => {
    item.addEventListener('click', () => {
      const tab = item.dataset.tab;
      switchTab(tab);
    });
  });
}

function switchTab(tabId) {
  state.activeTab = tabId;

  // Update Nav Buttons
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });

  // Update Tab Pages
  document.querySelectorAll('.tab-page').forEach(page => {
    page.classList.toggle('active', page.id === `tab-${tabId}`);
  });

  // Update Topbar Titles
  const titles = {
    dashboard: { title: 'Pipeline Dashboard', subtitle: 'Application telemetry, response rates, and pipeline lifecycle tracking' },
    runner: { title: 'Task Controller', subtitle: 'Assisted execution logs and Playwright script controller' },
    matcher: { title: 'Opportunity Matcher & Skill Gap Analysis', subtitle: 'Rank postings against verified profile, reject unpaid listings, and identify skill gaps' },
    applications: { title: 'Applications Tracker', subtitle: 'Comprehensive history of tracked positions, stages, and conversion notes' },
    targets: { title: 'Target Companies', subtitle: 'Curated list of high-priority target companies' },
    config: { title: 'Profile & Credentials', subtitle: 'Configure verified profile facts, preferences, and secure credentials' },
    scheduler: { title: 'Task Scheduler & Logs', subtitle: 'Windows hourly background automation controller' }
  };

  const t = titles[tabId] || titles.dashboard;
  document.getElementById('pageTitle').textContent = t.title;
  document.getElementById('pageSubtitle').textContent = t.subtitle;
}

// Toast Notifications
function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// Fetch System Status
async function fetchStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();

    document.getElementById('sidebarAccount').textContent = `Account: ${data.googleEmail}`;
    document.getElementById('kpiLastRefreshTime').textContent = data.lastRefresh ? `Log: ${data.lastRefresh.slice(0, 40)}...` : 'Never';

    if (data.scheduler) {
      state.schedulerInfo = data.scheduler;
      const schedState = data.scheduler.registered ? (data.scheduler.status || 'Active') : 'Not Scheduled';
      document.getElementById('kpiSchedulerState').textContent = schedState;
      document.getElementById('kpiSchedulerNext').textContent = data.scheduler.nextRun ? `Next: ${data.scheduler.nextRun}` : 'Task not registered';

      document.getElementById('schedStatusVal').textContent = schedState;
      document.getElementById('schedLastRunVal').textContent = data.scheduler.lastRun || 'N/A';
      document.getElementById('schedNextRunVal').textContent = data.scheduler.nextRun || 'N/A';
    }
  } catch (err) {
    console.error('Failed to fetch status:', err);
  }
}

// Real-Time SSE Log Listener
function initSSE() {
  const eventSource = new EventSource('/api/stream-logs');

  eventSource.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);

      if (msg.type === 'status') {
        updateExecutionStatus(msg.isRunning, msg.task);
      } else if (msg.type === 'history') {
        const codeElem = document.getElementById('terminalCode');
        codeElem.innerHTML = '';
        msg.logs.forEach(log => appendTerminalLog(log));
      } else if (msg.type === 'log') {
        appendTerminalLog(msg);
      } else if (msg.type === 'question') {
        handleIncomingQuestion(msg);
      }
    } catch (e) {
      console.error('SSE Error parsing event:', e);
    }
  };

  eventSource.onerror = (err) => {
    console.warn('SSE connection lost, reconnecting...', err);
  };
}

function updateExecutionStatus(isRunning, task) {
  state.isRunning = isRunning;
  state.currentTask = task;

  const runningBadge = document.getElementById('runningBadge');
  const stopBtn = document.getElementById('stopTaskBtn');
  const runBtn = document.getElementById('runCustomTaskBtn');

  if (isRunning) {
    runningBadge.classList.remove('hidden');
    stopBtn.classList.remove('hidden');
    runBtn.disabled = true;
    runBtn.style.opacity = '0.5';
  } else {
    runningBadge.classList.add('hidden');
    stopBtn.classList.add('hidden');
    runBtn.disabled = false;
    runBtn.style.opacity = '1';
  }
}

function appendTerminalLog(logData) {
  const codeElem = document.getElementById('terminalCode');
  const line = document.createElement('div');
  line.className = `log-${logData.level || 'stdout'}`;
  line.textContent = logData.text;
  codeElem.appendChild(line);

  const autoScroll = document.getElementById('terminalAutoScroll').checked;
  if (autoScroll) {
    const body = document.getElementById('terminalBody');
    body.scrollTop = body.scrollHeight;
  }
}

function clearTerminal() {
  document.getElementById('terminalCode').innerHTML = '// Console cleared.\n';
}

// Quick Launch Trigger
async function quickLaunch(script, args = [], taskName = 'Automation Run') {
  switchTab('runner');
  try {
    const res = await fetch('/api/run-task', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script, args, taskName })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(`Started task: ${taskName}`, 'success');
    } else {
      showToast(`Failed: ${data.error}`, 'error');
    }
  } catch (err) {
    showToast(`Server error: ${err.message}`, 'error');
  }
}

// Custom Task Execute
function executeCustomTask() {
  const script = document.getElementById('runnerScript').value;
  const args = [];

  if (document.getElementById('flagVisible').checked) args.push('--visible');
  if (document.getElementById('flagLive').checked) args.push('--live');
  if (document.getElementById('flagDryRun').checked) args.push('--dry-run');
  if (document.getElementById('flagLogin').checked) args.push('login');

  const scriptNames = {
    'naukri-profile-refresh.js': 'Naukri Profile Refresh',
    'naukri-auto-apply.js': 'Naukri Auto Apply',
    'linkedin-auto-apply.js': 'LinkedIn Auto Apply',
    'indeed-auto-apply.js': 'Indeed Auto Apply',
    'wellfound-auto-apply.js': 'Wellfound Auto Apply',
    'target-companies-apply.js': 'Target Companies Apply',
    'jobbie-auto-apply.js': 'Jobbie.io Interviews & Jobs',
    'relocate-auto-apply.js': 'Relocate.me International Jobs',
    'dice-auto-apply.js': 'Dice.com Home Feed & Jobs',
    'rezifi-auto-apply.js': 'Rezifi Discover Jobs',
    'apply-all.js': 'Apply to All 9 Platforms'
  };

  quickLaunch(script, args, scriptNames[script] || script);
}

async function stopRunningTask() {
  try {
    const res = await fetch('/api/stop-task', { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast('Stopping task execution...', 'info');
    } else {
      showToast(`Error: ${data.error}`, 'error');
    }
  } catch (err) {
    showToast(`Failed to stop task: ${err.message}`, 'error');
  }
}

// Applications Fetch & Filter
async function fetchApplications() {
  try {
    const res = await fetch('/api/applications');
    const data = await res.json();

    state.applications = data.applications || [];
    document.getElementById('kpiTotalApps').textContent = state.applications.length;
    document.getElementById('kpiDetailedCount').textContent = `${data.detailedCount || 0} detailed JSON records`;

    renderPlatformDistribution();
    renderRecentApps();
    filterApplications();
  } catch (err) {
    console.error('Failed to fetch applications:', err);
  }
}

function renderPlatformDistribution() {
  const counts = { Naukri: 0, LinkedIn: 0, Indeed: 0, Wellfound: 0, Other: 0 };
  state.applications.forEach(app => {
    const site = (app.Site || '').trim();
    if (counts[site] !== undefined) counts[site]++;
    else counts.Other++;
  });

  const total = state.applications.length || 1;
  const container = document.getElementById('platformBars');
  container.innerHTML = '';

  const colors = {
    Naukri: '#10b981',
    LinkedIn: '#6366f1',
    Indeed: '#06b6d4',
    Wellfound: '#f59e0b',
    Other: '#94a3b8'
  };

  Object.entries(counts).forEach(([platform, count]) => {
    const pct = Math.round((count / total) * 100);
    const row = document.createElement('div');
    row.className = 'bar-row';
    row.innerHTML = `
      <div class="bar-label-group">
        <span><strong>${platform}</strong> (${count})</span>
        <span class="text-muted">${pct}%</span>
      </div>
      <div class="bar-track">
        <div class="bar-fill" style="width: ${pct}%; background: ${colors[platform]};"></div>
      </div>
    `;
    container.appendChild(row);
  });
}

function renderRecentApps() {
  const recentList = document.getElementById('recentAppsList');
  const recent = state.applications.slice(0, 5);

  if (recent.length === 0) {
    recentList.innerHTML = '<div class="text-center p-4 text-muted">No applications recorded yet.</div>';
    return;
  }

  recentList.innerHTML = recent.map(app => {
    const dateStr = app.Date ? new Date(app.Date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Recent';
    const site = app.Site || 'Job';
    const siteBadgeClass = `badge-${site.toLowerCase()}`;
    return `
      <div class="p-3 mb-2 glass" style="border-radius: 8px; display: flex; align-items: center; justify-content: space-between;">
        <div>
          <div style="font-weight: 600; font-size: 0.92rem;">${escapeHtml(app.Role || 'Application')}</div>
          <div style="font-size: 0.78rem;" class="text-muted">${escapeHtml(app.Company || '')} • ${dateStr}</div>
        </div>
        <span class="platform-badge ${siteBadgeClass}">${escapeHtml(site)}</span>
      </div>
    `;
  }).join('');
}

function filterApplications() {
  const query = document.getElementById('appSearchInput').value.toLowerCase();
  const siteFilter = document.getElementById('appSiteFilter').value;

  state.filteredApps = state.applications.filter(app => {
    const matchesSite = siteFilter === 'ALL' || (app.Site || '').toLowerCase() === siteFilter.toLowerCase();
    const matchesQuery = !query || 
      (app.Role || '').toLowerCase().includes(query) ||
      (app.Company || '').toLowerCase().includes(query) ||
      (app.Skills || '').toLowerCase().includes(query);
    return matchesSite && matchesQuery;
  });

  state.appPage = 1;
  renderApplicationsTable();
}

function renderApplicationsTable() {
  const tbody = document.getElementById('applicationsTableBody');
  const total = state.filteredApps.length;

  if (total === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center p-4 text-muted">No matching applications found.</td></tr>';
    document.getElementById('tableInfoText').textContent = 'Showing 0 of 0 entries';
    return;
  }

  const start = (state.appPage - 1) * state.appPageSize;
  const end = Math.min(start + state.appPageSize, total);
  const pageApps = state.filteredApps.slice(start, end);

  tbody.innerHTML = pageApps.map(app => {
    const dateStr = app.Date ? new Date(app.Date).toLocaleString() : 'N/A';
    const site = app.Site || 'Other';
    const siteBadge = `badge-${site.toLowerCase()}`;
    const link = app.JobLink ? `<a href="${escapeHtml(app.JobLink)}" target="_blank" class="btn btn-sm btn-outline">View Job ↗</a>` : 'N/A';

    return `
      <tr>
        <td style="font-size: 0.82rem;" class="text-muted">${dateStr}</td>
        <td><span class="platform-badge ${siteBadge}">${escapeHtml(site)}</span></td>
        <td><strong>${escapeHtml(app.Role || 'N/A')}</strong></td>
        <td>${escapeHtml(app.Company || 'N/A')}</td>
        <td class="text-muted">${escapeHtml(app.Salary || 'N/A')}</td>
        <td>${link}</td>
      </tr>
    `;
  }).join('');

  document.getElementById('tableInfoText').textContent = `Showing ${start + 1} to ${end} of ${total} entries`;
  document.getElementById('currentPageText').textContent = state.appPage;
  document.getElementById('prevPageBtn').disabled = state.appPage === 1;
  document.getElementById('nextPageBtn').disabled = end >= total;
}

function changeAppPage(delta) {
  state.appPage += delta;
  renderApplicationsTable();
}

// Target Companies
async function fetchTargetCompanies() {
  try {
    const res = await fetch('/api/target-companies');
    const data = await res.json();

    state.targetCompanies = data.companies || [];
    document.getElementById('kpiTargetCompanies').textContent = state.targetCompanies.length;
    renderTargetCompanies();
  } catch (err) {
    console.error('Failed to fetch target companies:', err);
  }
}

function renderTargetCompanies() {
  const container = document.getElementById('targetCompaniesTags');
  const filter = (document.getElementById('targetFilterInput').value || '').toLowerCase();

  const filtered = state.targetCompanies.filter(c => c.toLowerCase().includes(filter));

  container.innerHTML = filtered.map((company, idx) => `
    <div class="target-tag">
      <span>${escapeHtml(company)}</span>
      <button class="tag-remove" onclick="removeTargetCompany('${escapeHtml(company)}')">×</button>
    </div>
  `).join('');
}

function addTargetCompany() {
  const input = document.getElementById('newTargetInput');
  const name = input.value.trim();
  if (!name) return;

  if (!state.targetCompanies.includes(name)) {
    state.targetCompanies.unshift(name);
    renderTargetCompanies();
    input.value = '';
    showToast(`Added ${name} to target pipeline`, 'info');
  }
}

function removeTargetCompany(name) {
  state.targetCompanies = state.targetCompanies.filter(c => c !== name);
  renderTargetCompanies();
}

async function saveTargetCompanies() {
  try {
    const res = await fetch('/api/target-companies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companies: state.targetCompanies })
    });
    if (res.ok) {
      showToast('Saved target companies list successfully!', 'success');
      document.getElementById('kpiTargetCompanies').textContent = state.targetCompanies.length;
    } else {
      showToast('Failed to save target companies.', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}

// Env Config Read & Write
async function fetchEnvConfig() {
  try {
    const res = await fetch('/api/env');
    const data = await res.json();

    state.envData = data;
    const form = document.getElementById('envForm');
    Object.keys(data).forEach(key => {
      const input = form.querySelector(`[name="${key}"]`);
      if (input) {
        if (data[key] === '••••••••') {
          input.value = '';
          input.placeholder = '•••••••• (Stored securely. Enter new value to change)';
        } else {
          input.value = data[key];
        }
      }
    });
  } catch (err) {
    console.error('Failed to fetch env config:', err);
  }
}

async function saveEnvConfig() {
  const form = document.getElementById('envForm');
  const formData = new FormData(form);
  const updatedEnv = { ...state.envData };

  for (const [key, value] of formData.entries()) {
    if (!value && state.envData[key] === '••••••••') {
      updatedEnv[key] = '••••••••';
    } else {
      updatedEnv[key] = value;
    }
  }

  try {
    const res = await fetch('/api/env', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updatedEnv)
    });
    if (res.ok) {
      showToast('Updated .env settings successfully!', 'success');
      fetchStatus();
      fetchEnvConfig();
    } else {
      showToast('Failed to update .env', 'error');
    }
  } catch (err) {
    showToast(`Error saving .env: ${err.message}`, 'error');
  }
}

function togglePasswordVisibility(inputId) {
  const input = document.getElementById(inputId);
  if (input.type === 'password') {
    input.type = 'text';
  } else {
    input.type = 'password';
  }
}

// Scheduler Controller
async function triggerSchedulerAction(action) {
  try {
    const res = await fetch('/api/scheduler', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(`Scheduler Action Completed: ${data.message || 'Success'}`, 'success');
      fetchStatus();
    } else {
      showToast(`Error: ${data.error}`, 'error');
    }
  } catch (err) {
    showToast(`Failed: ${err.message}`, 'error');
  }
}

// Log File Inspector
async function fetchLogFileContent() {
  const file = document.getElementById('logFileSelect').value;
  try {
    const res = await fetch(`/api/logs?file=${file}`);
    const data = await res.json();
    document.getElementById('logFileViewer').textContent = data.content;
  } catch (err) {
    document.getElementById('logFileViewer').textContent = 'Failed to load log file.';
  }
}

// Utilities
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Real-Time Analytics Funnel Loader
async function loadAnalytics() {
  try {
    const res = await fetch('/api/analytics');
    const data = await res.json();

    const metrics = data.metrics || {};
    const funnel = metrics.funnel || {};

    const elResponse = document.getElementById('kpiResponseRate');
    if (elResponse) elResponse.textContent = `${metrics.responseRate || 0}%`;

    const elInterview = document.getElementById('kpiInterviewRate');
    if (elInterview) elInterview.textContent = `${metrics.interviewRate || 0}%`;

    const elPipelines = document.getElementById('kpiActivePipelines');
    if (elPipelines) elPipelines.textContent = metrics.activePipelines || 0;

    const elOffers = document.getElementById('kpiOffers');
    if (elOffers) elOffers.textContent = metrics.offers || 0;

    const fApp = document.getElementById('funnelApplied');
    if (fApp) fApp.textContent = funnel.applied || data.total || 0;

    const fOA = document.getElementById('funnelOA');
    if (fOA) fOA.textContent = funnel.oa || 0;

    const fInt = document.getElementById('funnelInterview');
    if (fInt) fInt.textContent = funnel.interview || 0;

    const fOff = document.getElementById('funnelOffer');
    if (fOff) fOff.textContent = funnel.offer || 0;

  } catch (err) {
    console.error('Failed to load analytics:', err);
  }
}

// Opportunity Matcher Handlers
async function loadRankedOpportunities() {
  const container = document.getElementById('rankedOpportunitiesList');
  if (!container) return;

  try {
    const res = await fetch('/api/jobs/sample');
    const data = await res.json();
    const jobs = data.jobs || [];

    if (jobs.length === 0) {
      container.innerHTML = '<div class="text-center p-4 text-muted">No opportunities found.</div>';
      return;
    }

    container.innerHTML = jobs.map(job => {
      const isUnpaid = job.isUnpaid;
      let badgeClass = 'score-badge moderate';
      if (isUnpaid) badgeClass = 'score-badge unpaid';
      else if (job.matchScore >= 80) badgeClass = 'score-badge strong';
      else if (job.matchScore >= 60) badgeClass = 'score-badge good';

      const matchLabel = isUnpaid ? 'Unpaid Filtered' : `${job.matchScore}% Match`;

      const matchSkillsHtml = (job.matchingSkills || []).map(s => `<span class="skill-tag match">Match: ${escapeHtml(s)}</span>`).join('');
      const missingSkillsHtml = (job.missingSkills || []).map(s => `<span class="skill-tag missing">Gap: ${escapeHtml(s)}</span>`).join('');

      return `
        <div class="job-opportunity-card">
          <div class="job-opportunity-header">
            <div>
              <strong style="font-size: 1rem;">${escapeHtml(job.title)}</strong>
              <div class="text-muted text-sm">${escapeHtml(job.company)} • ${escapeHtml(job.location || 'Remote')} • <span style="color: #34d399;">${escapeHtml(job.salary || 'Competitive')}</span></div>
            </div>
            <span class="${badgeClass}">${escapeHtml(matchLabel)}</span>
          </div>
          <p class="text-sm mb-2" style="color: #cbd5e1; line-height: 1.4;">${escapeHtml(job.description || '')}</p>
          <div class="mt-2">
            ${matchSkillsHtml}
            ${missingSkillsHtml}
          </div>
        </div>
      `;
    }).join('');

  } catch (err) {
    container.innerHTML = `<div class="text-center p-4 text-danger">Failed to load opportunities: ${err.message}</div>`;
  }
}

async function calculateCustomMatch() {
  const title = document.getElementById('matchRoleInput').value.trim();
  const company = document.getElementById('matchCompanyInput').value.trim();
  const description = document.getElementById('matchDescInput').value.trim();

  if (!title && !description) {
    showToast('Please provide a job title or description to score.', 'error');
    return;
  }

  const resultContainer = document.getElementById('customMatchResult');
  resultContainer.classList.remove('hidden');
  resultContainer.innerHTML = '<div class="text-center p-3 text-muted">Scoring against verified candidate profile...</div>';

  try {
    const res = await fetch('/api/jobs/rank', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job: { title, company, description } })
    });
    const data = await res.json();
    const scored = (data.jobs && data.jobs[0]) ? data.jobs[0] : null;

    if (!scored) {
      resultContainer.innerHTML = '<div class="p-3 text-danger">Scoring failed.</div>';
      return;
    }

    const isUnpaid = scored.isUnpaid;
    let badgeClass = 'score-badge moderate';
    if (isUnpaid) badgeClass = 'score-badge unpaid';
    else if (scored.matchScore >= 80) badgeClass = 'score-badge strong';
    else if (scored.matchScore >= 60) badgeClass = 'score-badge good';

    const matchSkillsHtml = (scored.matchingSkills || []).map(s => `<span class="skill-tag match">Match: ${escapeHtml(s)}</span>`).join('');
    const missingSkillsHtml = (scored.missingSkills || []).map(s => `<span class="skill-tag missing">Gap: ${escapeHtml(s)}</span>`).join('');

    resultContainer.innerHTML = `
      <div class="p-4 glass" style="border-radius: var(--radius-md); border-color: var(--primary-glow);">
        <div class="d-flex justify-content-between align-items-center mb-2" style="display: flex; justify-content: space-between;">
          <strong>Match Assessment:</strong>
          <span class="${badgeClass}">${isUnpaid ? 'Rejected (Unpaid)' : `${scored.matchScore}% Match (${scored.rating})`}</span>
        </div>
        ${isUnpaid ? '<p class="text-danger text-sm mb-2">[Disqualified] This position was detected as unpaid or zero-stipend and should not be applied to.</p>' : ''}
        <div class="mt-2">
          <div class="text-sm text-muted mb-1">Matched Candidate Skills:</div>
          <div>${matchSkillsHtml || '<span class="text-muted text-sm">None explicitly extracted</span>'}</div>
        </div>
        <div class="mt-2">
          <div class="text-sm text-muted mb-1">Missing / Gap Skills:</div>
          <div>${missingSkillsHtml || '<span class="text-muted text-sm">No missing skills detected!</span>'}</div>
        </div>
      </div>
    `;

  } catch (err) {
    resultContainer.innerHTML = `<div class="p-3 text-danger">Error: ${err.message}</div>`;
  }
}

// Interactive Question Inbox Modal State
let activeQuestion = null;

function handleIncomingQuestion(q) {
  activeQuestion = q;
  showToast(`Action Needed: Form question requires answer`, 'info');
  appendTerminalLog({
    level: 'warn',
    text: `[QUESTION] [${q.id}]: "${q.question}" (${q.jobTitle || 'Role'} at ${q.company || 'Company'})`
  });

  const modal = document.getElementById('questionModalOverlay');
  if (modal) {
    document.getElementById('modalJobContext').textContent = `${q.jobTitle || 'Role'} at ${q.company || 'Company'}`;
    document.getElementById('modalQuestionPrompt').textContent = `"${q.question}"`;
    const input = document.getElementById('modalAnswerInput');
    input.value = q.suggestion || '';
    modal.classList.remove('hidden');
    input.focus();
  } else {
    const ans = prompt(`Form Question:\n"${q.question}"\n\nCompany: ${q.company || 'N/A'}`, q.suggestion || '');
    if (ans !== null) submitQuestionAnswer(q.id, ans.trim(), false, q.question);
  }
}

function closeQuestionModal() {
  const modal = document.getElementById('questionModalOverlay');
  if (modal) modal.classList.add('hidden');
  if (activeQuestion) {
    submitQuestionAnswer(activeQuestion.id, '', false, activeQuestion.question);
    activeQuestion = null;
  }
}

function submitModalAnswer() {
  if (!activeQuestion) return;
  const input = document.getElementById('modalAnswerInput');
  const remember = document.getElementById('modalRememberCheckbox').checked;
  const text = (input ? input.value : '').trim();

  submitQuestionAnswer(activeQuestion.id, text, remember, activeQuestion.question);

  const modal = document.getElementById('questionModalOverlay');
  if (modal) modal.classList.add('hidden');
  activeQuestion = null;
}

async function submitQuestionAnswer(id, text, remember = false, question = '') {
  try {
    const res = await fetch('/api/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, text, remember, question }),
    });
    if (res.ok) {
      showToast('Answer delivered to assistant.', 'success');
    } else {
      showToast('Failed to deliver answer.', 'error');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`, 'error');
  }
}
