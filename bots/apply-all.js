/**
 * bots/apply-all.js
 * Master orchestrator to run all 9 job application bots sequentially:
 * 1. Naukri Auto-Apply
 * 2. LinkedIn Easy Apply
 * 3. Indeed Auto-Apply
 * 4. Wellfound Auto-Apply
 * 5. Target Companies Apply
 * 6. Jobbie.io Interviews & Jobs
 * 7. Relocate.me International Jobs
 * 8. Dice.com Home Feed & Jobs
 * 9. Rezifi Discover Jobs
 *
 * Catches errors per-platform so a failure or network hiccup in one
 * does not abort subsequent application runs.
 *
 * Usage:
 *   node bots/apply-all.js --visible
 *   node bots/apply-all.js --dry-run --visible
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT_DIR = path.resolve(__dirname, '..');
const LOG_FILE = path.join(ROOT_DIR, 'apply-all.log');

const ARGS = process.argv.slice(2);
const IS_VISIBLE = ARGS.includes('--visible') || ARGS.includes('watch') || ARGS.includes('--watch');
const IS_DRY_RUN = ARGS.includes('--dry-run');
const IS_LIVE = ARGS.includes('--live') || !IS_DRY_RUN;

const log = (msg) => {
  const line = `[${new Date().toLocaleString()}] [APPLY-ALL] ${msg}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {}
};

const BOTS = [
  {
    name: 'Naukri Auto-Apply',
    script: 'naukri-auto-apply.js',
    getArgs: () => [
      ...(IS_VISIBLE ? ['--visible'] : []),
      ...(IS_DRY_RUN ? ['--dry-run'] : []),
    ],
  },
  {
    name: 'LinkedIn Easy Apply',
    script: 'linkedin-auto-apply.js',
    getArgs: () => [
      ...(IS_VISIBLE ? ['--visible'] : []),
      ...(IS_DRY_RUN ? ['--dry-run'] : []),
    ],
  },
  {
    name: 'Indeed Auto-Apply',
    script: 'indeed-auto-apply.js',
    getArgs: () => [
      ...(IS_VISIBLE ? ['--visible'] : []),
      ...(IS_DRY_RUN ? ['--dry-run'] : []),
    ],
  },
  {
    name: 'Wellfound Auto-Apply',
    script: 'wellfound-auto-apply.js',
    getArgs: () => [
      ...(IS_VISIBLE ? ['--visible'] : []),
      ...(IS_DRY_RUN ? ['--dry-run'] : ['--live']),
    ],
  },
  {
    name: 'Target Companies Apply',
    script: 'target-companies-apply.js',
    getArgs: () => [
      ...(IS_VISIBLE ? ['--visible'] : []),
      ...(IS_DRY_RUN ? ['--dry-run'] : []),
    ],
  },
  {
    name: 'Jobbie.io Interviews & Jobs',
    script: 'jobbie-auto-apply.js',
    getArgs: () => [
      ...(IS_VISIBLE ? ['--visible'] : []),
      ...(IS_DRY_RUN ? ['--dry-run'] : []),
    ],
  },
  {
    name: 'Relocate.me International Jobs',
    script: 'relocate-auto-apply.js',
    getArgs: () => [
      ...(IS_VISIBLE ? ['--visible'] : []),
      ...(IS_DRY_RUN ? ['--dry-run'] : []),
    ],
  },
  {
    name: 'Dice.com Home Feed & Jobs',
    script: 'dice-auto-apply.js',
    getArgs: () => [
      ...(IS_VISIBLE ? ['--visible'] : []),
      ...(IS_DRY_RUN ? ['--dry-run'] : []),
    ],
  },
  {
    name: 'Rezifi Discover Jobs',
    script: 'rezifi-auto-apply.js',
    getArgs: () => [
      ...(IS_VISIBLE ? ['--visible'] : []),
      ...(IS_DRY_RUN ? ['--dry-run'] : []),
    ],
  },
];

function runBot(bot) {
  return new Promise((resolve) => {
    const scriptPath = path.join(__dirname, bot.script);
    const args = bot.getArgs();
    log(`>>> Starting ${bot.name} (node ${bot.script} ${args.join(' ')})`);

    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      env: { ...process.env },
    });

    child.on('error', (err) => {
      log(`[ERROR] Failed to spawn ${bot.name}: ${err.message}`);
      resolve({ name: bot.name, code: -1, error: err.message });
    });

    child.on('close', (code) => {
      if (code === 0) {
        log(`✓ Finished ${bot.name} successfully (Exit code: ${code})`);
      } else {
        log(`! Finished ${bot.name} with warnings/exit code ${code}`);
      }
      resolve({ name: bot.name, code });
    });
  });
}

async function main() {
  log(`================================================================`);
  log(`Starting All ${BOTS.length} Application Bots Sequentially`);
  log(`Mode: ${IS_DRY_RUN ? 'DRY-RUN' : 'LIVE'} | Visible: ${IS_VISIBLE}`);
  log(`Cooldown: Halved (7.5s - 15s)`);
  log(`================================================================`);

  const results = [];
  for (let i = 0; i < BOTS.length; i++) {
    const bot = BOTS[i];
    log(`[${i + 1}/${BOTS.length}] Launching platform: ${bot.name}...`);
    const res = await runBot(bot);
    results.push(res);
    if (i < BOTS.length - 1) {
      log(`Waiting 4s for browser process cleanup before next platform...`);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }

  log(`================================================================`);
  log(`All ${BOTS.length} Application Rounds Completed!`);
  for (const r of results) {
    log(`  - ${r.name}: ${r.code === 0 ? 'COMPLETED' : `EXITED (${r.code})`}`);
  }
  log(`================================================================`);
}

main().catch((err) => {
  log(`Fatal error in apply-all runner: ${err.message}`);
  process.exit(1);
});
