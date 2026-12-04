// PreToolUse hook for the browser reader. Claude Code runs this before every tool call and passes the call as JSON on stdin.
// The policy arrives in RS_BROWSER_POLICY. Everything here fails closed: a missing policy, bad input or any error is a deny.
// (A hook that crashes does NOT block the call, so the server also runs this file once before every run and refuses to start
// the browser unless it answers "deny" to a bad call and "no objection" to a good one.)
import fs from 'node:fs';
import { decide } from './browser-policy.mjs';

const block = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `Resume Studio: ${reason}` } });

let out;
try {
  const policy = JSON.parse(process.env.RS_BROWSER_POLICY ?? 'null');
  const event = JSON.parse(fs.readFileSync(0, 'utf8'));
  const verdict = decide(event.tool_name, event.tool_input, policy);
  // No opinion on allow: the --allowedTools list still decides. An explicit "allow" here could override a denial elsewhere.
  out = verdict.allow ? {} : block(verdict.reason);
} catch (e) {
  out = block(`guard error (${e instanceof Error ? e.message : 'unknown'})`);
}
process.stdout.write(JSON.stringify(out));
