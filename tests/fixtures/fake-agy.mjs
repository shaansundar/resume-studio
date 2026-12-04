#!/usr/bin/env node
// A stand-in for the `agy` (Antigravity) CLI. Logs how it was invoked and replays queued JSON answers in agy's stream-json shape.
//   FAKE_AGY_LOG      append one JSON line per invocation (print runs log the stdin message too)
//   FAKE_AGY_QUEUE    file holding a JSON array of answers, replayed in order (or FAKE_AGY_ANSWER: one fixed answer)
//   FAKE_AGY_MODE     permission_mode reported in the init event (default "strict")
//   FAKE_AGY_TOOL     emit a tool step with this name before answering
//   FAKE_AGY_HANG     emit init, read the prompt, then never answer
//   FAKE_AGY_FAIL     answer with an error result
//   FAKE_AGY_TEXT     answer only in `response` (no structured_output), as this exact text
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const log = (o) => process.env.FAKE_AGY_LOG && fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify({ cwd: process.cwd(), ...o }) + '\n');
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const keepAlive = () => new Promise(() => setInterval(() => {}, 1_000_000));

if (args[0] === '--version') {
  console.log('1.5.23-fake');
  process.exit(0);
}
if (args[0] === 'models') {
  console.log('Fetching available models...');
  console.log('gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)');
  console.log('gemini-4-carbon-medium\tGemini 4 Carbon (Medium)');
  console.log('claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)');
  process.exit(0);
}
if (args[0] === 'conversations') {
  log({ kind: 'conversations', args });
  process.exit(0);
}

// A print run. Like the real one, announce the session first and only then read the prompt from stdin.
emit({ event: 'init', init: { model: args[args.indexOf('--model') + 1], cwd: process.cwd(), tools: [{ name: 'run_command' }], permission_mode: process.env.FAKE_AGY_MODE ?? 'strict', json_schema: {} } });
let raw = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) raw += chunk;
const conversation = crypto.randomUUID();
log({ kind: 'run', args, message: raw ? JSON.parse(raw.trim().split('\n')[0]) : null, conversation });

// agy keeps a transcript of every conversation under brain/<id>/
if (process.env.RS_AGY_HOME) {
  const dir = path.join(process.env.RS_AGY_HOME, 'brain', conversation, '.system_generated', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'transcript.jsonl'), raw);
}
// ... and a debug log per process that names the conversation and carries text from the run
if (process.env.RS_AGY_HOME) {
  const logs = path.join(process.env.RS_AGY_HOME, 'log');
  fs.mkdirSync(logs, { recursive: true });
  fs.writeFileSync(path.join(logs, `cli-20261203_${String(process.pid).padStart(6, '0').slice(-6)}.log`), `I1203 server.go] conversation ${conversation}\nLast step: PLANNER_RESPONSE ${raw.slice(0, 200)}\n`);
}
emit({ event: 'step_update', step_update: { conversation_id: conversation, step_index: 0, state: 'DONE', step_type: 'user_input' } });
if (process.env.FAKE_AGY_TOOL) {
  emit({ event: 'step_update', step_update: { conversation_id: conversation, step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: process.env.FAKE_AGY_TOOL, tool_info: { name: process.env.FAKE_AGY_TOOL, parameters: { query: 'x' } } } });
  await new Promise((r) => setTimeout(r, 300));
}
if (process.env.FAKE_AGY_HANG) await keepAlive();
if (process.env.FAKE_AGY_FAIL) {
  emit({ event: 'result', result: { conversation_id: conversation, status: 'ERROR', response: '', error: process.env.FAKE_AGY_FAIL } });
  process.exit(0);
}

let next;
if (process.env.FAKE_AGY_TEXT) next = null;
else if (process.env.FAKE_AGY_ANSWER) next = JSON.parse(process.env.FAKE_AGY_ANSWER);
else {
  const queue = JSON.parse(fs.readFileSync(process.env.FAKE_AGY_QUEUE, 'utf8'));
  next = queue.shift();
  fs.writeFileSync(process.env.FAKE_AGY_QUEUE, JSON.stringify(queue));
}
emit({ event: 'step_update', step_update: { conversation_id: conversation, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'ok' } });
const result = { conversation_id: conversation, status: 'SUCCESS', response: process.env.FAKE_AGY_TEXT ?? JSON.stringify(next), duration_seconds: 1, num_turns: 1 };
if (!process.env.FAKE_AGY_TEXT) result.structured_output = next;
emit({ event: 'result', result });
