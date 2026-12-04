#!/usr/bin/env node
// A stand-in for the `claude` CLI. Logs how it was invoked and replays queued JSON answers.
import fs from 'node:fs';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('9.9.9 (Fake Claude)');
  process.exit(0);
}
let prompt = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) prompt += chunk;

if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args, prompt, cwd: process.cwd(), policy: process.env.RS_BROWSER_POLICY }) + '\n');

// Browser-reader runs (--output-format stream-json): replay FAKE_CLAUDE_STREAM, a JSON array of events, one per line.
// FAKE_CLAUDE_HANG keeps the process alive afterwards, like a stuck run, until it is killed.
if (args.includes('stream-json')) {
  for (const e of JSON.parse(process.env.FAKE_CLAUDE_STREAM ?? '[]')) {
    process.stdout.write(JSON.stringify(e) + '\n');
    if (process.env.FAKE_CLAUDE_STREAM_DELAY) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CLAUDE_STREAM_DELAY)));
  }
  if (process.env.FAKE_CLAUDE_HANG) await new Promise(() => setInterval(() => {}, 1_000_000)); // the timer keeps node alive
  process.exit(0);
}
if (process.env.FAKE_CLAUDE_FAIL) {
  process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: process.env.FAKE_CLAUDE_FAIL }));
  process.exit(1);
}
if (process.env.FAKE_CLAUDE_SLEEP) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CLAUDE_SLEEP)));

// FAKE_CLAUDE_ANSWER: one fixed answer for every call (safe for parallel runs). Otherwise replay the queue in order.
let next;
if (process.env.FAKE_CLAUDE_ANSWER) next = JSON.parse(process.env.FAKE_CLAUDE_ANSWER);
else {
  const queueFile = process.env.FAKE_CLAUDE_QUEUE;
  const queue = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
  next = queue.shift();
  fs.writeFileSync(queueFile, JSON.stringify(queue));
}
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(next), structured_output: next, total_cost_usd: 0.001 }));
