/**
 * Fake bot fixture for testing runner, SSE logs, and stdin question bridge
 * without interacting with live job platforms.
 */
const readline = require('readline');

const args = process.argv.slice(2);
console.log(`[FakeBot] Starting simulated bot session. Flags: ${args.join(' ') || 'none'}`);
console.log(`[FakeBot] Scanning jobs in simulated mode...`);

setTimeout(() => {
  console.log(`[FakeBot] Found match: Senior Full Stack Engineer at Acme Labs`);
  console.log(`[FakeBot] Opening application modal...`);

  // Emit question for the bridge
  const questionPayload = {
    id: 'test-q1',
    question: 'How many years of experience do you have with TypeScript?',
    fieldType: 'input',
    jobTitle: 'Senior Full Stack Engineer',
    company: 'Acme Labs',
    suggestion: '3',
  };

  process.stdout.write(`@@QUESTION ${JSON.stringify(questionPayload)}\n`);

  if (!process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin });
    const timer = setTimeout(() => {
      console.log(`[FakeBot] Timeout waiting for answer. Proceeding with default.`);
      finish();
    }, 10000);

    rl.on('line', (line) => {
      if (line.startsWith('@@ANSWER ')) {
        clearTimeout(timer);
        try {
          const answerData = JSON.parse(line.slice(9));
          console.log(`[FakeBot] Received answer: "${answerData.text}"`);
        } catch {
          console.log(`[FakeBot] Received raw answer: "${line.slice(9)}"`);
        }
        rl.close();
        finish();
      }
    });
  } else {
    finish();
  }
}, 1000);

function finish() {
  setTimeout(() => {
    console.log(`[FakeBot] Application processed successfully.`);
    console.log(`[FakeBot] Session finished with exit code 0`);
    process.exit(0);
  }, 500);
}
