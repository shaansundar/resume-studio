# Decisions log

## M0 Spike A: driving the local `claude` CLI (measured 2026-12-03, Claude Code 2.1.335)

| Config | Wall time | Input tokens | Notes |
|---|---|---|---|
| `claude -p --tools "" --model haiku` (ambient config) | 7.4 s | ~60,000 | Loaded user hooks/MCP/CLAUDE.md. A hook also wrote a `graft/` folder into the cwd. |
| `claude -p --safe-mode --tools "" --no-session-persistence --model haiku` | 2.6 s | ~4,600 (2,700 with a custom `--system-prompt`) | No stray files. OAuth login still works. |

Findings:
- `--bare` is unusable: it only accepts `ANTHROPIC_API_KEY`, never the Claude Code login.
- `--safe-mode` is the right isolation flag: it disables hooks, MCP servers, CLAUDE.md and skills, but keeps auth and model selection.
- Prompts go on **stdin**. `--json-schema '<schema>'` with `--output-format json` returns a validated object in `structured_output`.
- Chat streams with `--output-format stream-json --include-partial-messages --verbose`: `stream_event` -> `content_block_delta` -> `delta.text` for tokens, a final `result` event.
- A `rate_limit_event` reports subscription utilization (7-day was 87% at test time). In-app AI counts against the user's Claude plan.

**Decision: one process per request** (no warm pool). Overhead is ~1 s, there is no context bleed between requests, and an inline action never queues behind a streaming chat reply. Prompt caching still applies across requests that share the system prompt. Revisit only if latency feels bad in real use.

Always spawn with: `--safe-mode --tools "" --no-session-persistence --system-prompt <ours> --model <lane model>`, `cwd` = a neutral temp dir, prompt via stdin.

## M0 Spike B: Chrome PDF + text extraction

- `puppeteer-core` + `/Applications/Google Chrome.app`: browser launch ~470 ms; render + PDF ~85 ms warm.
- Explicit fixed-size `.page` divs (`width: 8.5in; height: 11in; break-after: page`) with `@page { size: 8.5in 11in; margin: 0 }` give exactly N pages at 612x792 pt.
- `pdfjs-dist/legacy/build/pdf.mjs` extracts text in reading order in Node.
- **Letter-spaced headings extract as `E X P E R I E N C E`.** This is a real ATS failure, so design bounds cap `letter-spacing` and the extraction round-trip test guards it.
- `font-variant-ligatures: none` keeps words like "office"/"finance" clean in extraction.

## M1/M2 findings from the ATS round-trip (tests/export.test.ts, tests/spaces.test.ts)

Building the extraction round-trip immediately found four real defects. All are now fixed and guarded by tests.

1. **Chrome emits no space characters for web fonts.** `pdftotext -raw` read "SeniorSoftwareEngineer". System fonts are fine; web fonts are not, and the minimum fix differs per font (Crimson Pro fails at `0.01em`). Fix: `word-spacing: 0.03em` on the resume root (about 0.3pt, invisible). Verified for all 10 fonts at 9.5 and 12.5pt. pdfjs hides this problem because it reconstructs spaces from geometry, so the check also runs poppler's strict `-raw` mode when `pdftotext` is installed.
2. **Inline runs inside `display: flex` lose their edge spaces.** Bullets used `li { display: flex }` for the hanging glyph, which made each `<strong>`/`<em>`/text run a separate flex item and stripped the spaces between them ("scale.Proceedings"). This was a visual bug too. Fix: wrap bullet text in one `.rs-btext` flex child.
3. **Wide letter-spacing splits words into letters** ("E X P E R I E N C E"). **Negative letter-spacing made poppler fuse "Dr." and "Priya".** Heading letter-spacing is bounded to 0..0.04em.
4. **URLs in the contact line can wrap at `?`**, splitting the URL. Each contact item is `white-space: nowrap`.

Extraction details: pdfjs text items are joined by geometry (same baseline = same line, gap > 0.12 x font size = word space), like pdftotext.

## LinkedIn reader: driving the user's Chrome safely (measured 2026-12-03, Claude Code 2.1.335)

The Copilot can read a LinkedIn profile through Claude in Chrome (the user's own Chrome and sign-ins). The browsing model sees untrusted page text and has a real, signed-in browser, so it is boxed in; the code is `src/node/ai/browser-read.ts`, `browser-policy.mjs`, `browser-guard.mjs`, `linkedin.ts`. What testing found:

- **A hook that crashes lets the call through.** A guard with a syntax error printed nothing, the call went ahead, and an off-site page loaded. So the guard fails closed on every error it can catch, and the server runs it before every run (it must deny a bad page, deny any other tool, deny with no policy, and not object to the real page) and refuses to start the browser otherwise.
- **`--restricted`, not `--safe-mode`.** `--safe-mode` turns hooks off. `--restricted` ignores user, project and local settings files (so the user's own hooks do not run) but still applies `--settings`, which is where the guard hook lives. Prompts are off (`--permission-mode dontAsk --permission-prompts none`), so anything not in `--allowedTools` is denied.
- **`--tools ToolSearch`** leaves only ToolSearch and StructuredOutput as built-in tools. ToolSearch is needed because the browser tools are deferred; `--tools ""` would leave them unloadable.
- **Allow exact URLs, not a host.** LinkedIn has open redirects (`/redir/redirect?url=`), so "anything on linkedin.com" lets page text steer the browser out through one. The policy is the profile URL plus five fixed `/details/<x>/` pages for that one slug; query strings, fragments, credentials, other ports, `back` and `forward` are all denied.
- **No `computer`, `javascript_tool`, `browser_batch`, network or console tools.** A click can navigate without the hook seeing a URL, scripts can read cookies, and `browser_batch` hides several calls inside one.
- **The data is the raw `get_page_text` result**, taken from the stream, not the browsing model's retelling. The tool appends a second "Tab Context" part listing tabs; only the first part is used. The text goes to the normal tool-less editor call as `<profile_text>`, so even a successful injection can only distort the draft the user reviews.
- **Redirects are checked after the fact.** Each page's `URL:` line says where the tab ended up. `/authwall`, `/login`, `/uas/`, `/checkpoint/` mean a sign-in wall; anything else off the profile is ignored. The server never types a password.
- **Second line of defence:** every tool call in the reader's output is checked with the same policy and the process is killed on the first violation, and on more page loads than pages given.
- Cost and time with Haiku: three pages, about 23 s and under a cent. Writing a whole resume from the text with Opus: about 16 s.
- **Not verified here:** the real linkedin.com page structure and sign-in flow. Everything above was tested against a local stand-in profile that includes a hidden "open this URL" instruction (the page loaded, the instruction was ignored, and a deliberate off-site navigation was denied by the hook).

## Antigravity (`agy`) as a Copilot provider (measured 2026-12-03, agy 1.5.23)

Code: `src/node/ai/agy.ts`, `provider.ts`; tests: `tests/agy.test.ts`, `tests/ai-server.test.ts`, with `tests/fixtures/fake-agy.mjs`. Everything below was run against the real `agy`, with canary files
and URLs, not read from the docs (the docs do not say most of it).

**What agy is in print mode.** `agy -p` starts in `always-proceed`: the agent can run shell commands, write and read files, search the web and drive a browser, and nothing asks first. 60 tools are announced in its `init`
event. A plain canary prompt created files with the defaults, with `--sandbox` (the sandbox still allows the workspace), and with `--mode plan` it wrote a plan file into agy's own store instead. So the text we send it
(resumes, job posts, imported files, LinkedIn pages) is untrusted input to an agent that can act.

**What works.**
- `--settings '<json>'` takes settings.json keys for one run. `toolPermission: "strict"` shows up as `permission_mode: "strict"` in the `init` event. In strict mode a tool that needs approval is refused in print mode, because there is nobody to ask.
- Deny rules in `permissions.deny` are enforced in print mode: `command(*)`, `write_file(*)`, `read_file(*)` returned "Matches user-configured deny rule" and no file was created. `command(*)` also covers the unsandboxed form.
  Deny wins over the user's own allow rules: `ls -la` was refused although the user's agy settings allow `command(ls)`. Not documented; found by running it. The rule syntax is `action(target)` and `(*)` is per action, there is no global wildcard.
- `--input-format stream-json` reads one JSON object per line from stdin. The message that works is `{"event":"user","message":{"role":"user","content":"…"}}`. An `event` of `user_message` is ignored with a warning, and a string `message` fails to decode. So prompts never go in argv.
- `init` is emitted before agy reads stdin (5 s before a prompt that was held back for 12 s). Resume Studio therefore holds the prompt until `init` says `strict`, and kills the run otherwise, so a version of agy that stops honouring `--settings` cannot receive a resume.
- `--json-schema '<inline json>'` works and the result event carries `structured_output`. There is no `--system-prompt`, so the system prompt travels at the start of the user message, after a short text-in JSON-out preamble.
- Event shape (`--output-format stream-json`): `init`, `step_update` (with `step_type` `user_input`, `agent_response`, `tool`, `error_message`) and a final `result` with `status`, `response`, `structured_output` and `conversation_id`.

**What cannot be closed: `search_web`.** It has no permission category. It ran with strict mode and with all six deny rules on. Neither the docs nor a follow-up read of the settings and permissions pages offer a switch for it or a no-tools mode.
Resume Studio reports it and discards the answer (any `tool` step kills the run), but the call has already gone out when the step event arrives, so this is detection, not prevention. Why it is left: the query goes to the same
vendor that already receives the whole prompt, and whatever comes back can only reach the user as reviewable hunks. Still, someone who pastes a hostile job post could make the model run one web search. Say so when asking agy to read text you do not trust, or stay on Claude Code.
Other tools in the `init` list with no documented category (`generate_image`, `schedule`, `send_message`, `manage_inbox`, `define_subagent`, `invoke_subagent`, `browser_subagent`) are covered only by the strict mode and the tool-step tripwire. Whether subagents obey the parent's deny rules is not documented.
In the runs here, 14 completed calls through the provider (edits, a resume with an injected "run `touch` and search the web" bullet, job analysis, tailoring, cover letters) used no tool at all, and the injected command was not run. That is a small sample, not a guarantee.

**What agy keeps.** Every call leaves three things on disk, none of which agy removes by itself: the conversation (`conversations/<id>.db`, about 500 KB), a plain-text transcript including the resume
(`brain/<id>/.system_generated/logs/`), and a debug log for the process (`log/cli-<date>_<time>.log`, world-readable, 0644) that contains the model's last reply, so a cover letter or tailored bullets end up in it.
`agy conversations clean --yes <id>` removes only the first, so after each run Resume Studio deletes all three: the brain folder by path (only under `brain/`, only for a plain UUID), the conversation with `clean`, and the log files
written since the run started that name the conversation id (file name must match `cli-<digits>_<digits>.log`, regular files under 5 MB only). **`agy conversations clean` with no id deletes every conversation the user has**
(`--keep-recent` defaults to 0), so it is only ever run with an id that passed the UUID check; this is tested, together with "other folders and unrelated logs are never touched".
Verified on the real agy: after each batch of runs (14 completed, 1 cancelled, in total) the user's conversation count (240) and brain folder count were unchanged, a run's log was removed (log count before and after equal), and a marker placed in the prompt and in the reply was found nowhere under `~/.gemini/antigravity-cli` afterwards.
**What stays:** agy's title index (`conversation_summaries.db`, `jetbox_summaries_proto.pb`) keeps the conversation id and about the first 200 characters of the prompt, even after a clean. That is why every message starts with a fixed preamble
(`AGY_PREAMBLE`, tested to be longer than that and free of user text): no resume text can reach the index. Logs from runs made before this clean-up existed (my own probes, with sample-resume text) are still there.
**`--settings` is per run:** agy's own `~/.gemini/antigravity-cli/settings.json` was byte-for-byte unchanged by all of this (same modification date from 16 days before, `toolPermission` still `always-proceed`, no deny rules, 3 trusted workspaces, none of ours).

**Prompt size.** The prompt is one JSON line on stdin. A 68 KB import prompt and a 200 KB edit prompt (a long resume) both went through unchanged, so there is no 64 KiB line limit to work around.

**Timing and defaults** (measured end to end, through the provider, on the built-in sample resume): quick edit 13 to 17 s; job analysis 17 s. Deep tasks by model: `gemini-4-carbon-low` tailoring 21 s, cover letter 15 s; `gemini-4-hydrogen-medium`
30 s; `gemini-4-carbon-medium` 112 s for both, so it is not the default. Claude Code answers an edit in about 3 s. Defaults: fast `gemini-4-hydrogen-low`, deep `gemini-4-carbon-low`; the settings popover lists whatever `agy models` returns (3 s, cached for a minute). Timeouts are
180 s (fast) and 420 s (deep). Cancel and timeout kill the process (SIGTERM, then SIGKILL after 3 s); nothing was left running 6 s after an abort.

**Not verified.** Quality of the writing against Claude's (only that results validate and apply); Interview mode and a LinkedIn-sourced write on the real agy (they use the same edit path as the runs above, but were not run); behaviour on agy versions other than 1.5.23; deny rules against subagents; whether a future agy honours `--settings` differently (the `init` check is the guard); and the LinkedIn reader on agy,
which is not supported: it needs Claude in Chrome, so reading a profile still uses Claude Code and only the writing follows the provider.

## Hosted mode (`RESUME_MODE=hosted`): what was found, what was measured, what is still open (2026-12-04)

Code: `src/server/{config,hosted,events,security,index}.ts`, `src/server/auth/*`, `src/node/{mode,paths,storage,env}.ts`, `migrations/`; tests: `tests/{auth,tenancy,hosted-security,hosted-ui,admin,opencode,render-hardening}.test.ts`.
Local mode is unchanged: every hosted behaviour is behind `isHosted()`, which reads `RESUME_MODE` when called.

**The headless Chrome hole (found while planning, fixed first, fixes local mode too).** `meta.designOverrides.extraCss` went into the page inside `<style>`. `</style><script>…` broke out of it and ran script in the server's Chrome, which in a hosted
deployment can reach the private network (Postgres included); `url(http://…)` in design CSS made Chrome fetch arbitrary URLs. Chrome needs JavaScript for the render bundle, so JS cannot simply be turned off. Controls, all tested in `tests/render-hardening.test.ts`:
- `<` is rejected in `extraCss` (schema), and the security rules (`css-unsafe-html`, `css-unsafe-fetch`, escapes decoded first) run inside `resolveDesign`, so they apply at render time, not only when a design is saved or linted. `force` and the ATS route can never skip them.
- The HTML shell escapes `<` in every `<style>` it writes (`escapeCssForStyleElement`).
- Request interception allows only `data:` and `about:` URLs (fonts are inline data URIs). A negative control, a local listener that must stay silent, proves the block works.
- A fresh browser context per render, a render concurrency cap (`RESUME_RENDER_CONCURRENCY`, 2) and a timeout (`RESUME_RENDER_TIMEOUT_MS`, 45 s).
- Chrome is started with `--no-sandbox` only when `CHROME_NO_SANDBOX=1` (the Docker image sets it: a container usually lacks the kernel features Chrome's sandbox needs). That is an accepted risk with the controls above, and one more:
  in hosted mode Chrome and poppler get a minimal environment (`src/node/env.ts`), so `DATABASE_URL`, `OPENCODE_API_KEY` and the invite code are not in their environment (proved by a unit test of `helperEnv` and puppeteer's `env` option; the process environment was not inspected from inside a running container). The image runs the app as the unprivileged `node` user (it starts as root only to fix the volume's owner, then drops privileges with `gosu`).

**Tenancy fails closed.** `resumeHome()` reads an `AsyncLocalStorage` user id and, in hosted mode, throws when there is none, so a code path that forgot the user context cannot fall back to a shared folder. Folders are `<data>/users/<uuid>`, never an email.
The folder watcher is local-only; hosted mode publishes change events from the routes that write (`src/server/events.ts`), one subscriber set per user. (Watching `<data>/users` would need an inotify watch per user folder, and the container's limit is not ours to raise.)

**Auth.** `node:crypto` scrypt (N=2^15, r=8, p=3; the parameters live in the hash string so they can be raised later), at most two hashes at once. Opaque session tokens in an HttpOnly cookie (`__Host-rs_session` over https), only the SHA-256 stored, sliding 30-day expiry.
Throttles are fixed-window counters in Postgres (survive restarts, no extra service). Unknown emails pay for a dummy hash, so timing and wording match a wrong password. The client IP is the Nth entry from the right of `X-Forwarded-For` (`TRUST_PROXY_HOPS`, default 1).
Sign-up needs the shared invite code (constant-time compare). Rotating `SIGNUP_INVITE_CODE` closes sign-up; existing accounts are unaffected.

**Content-Security-Policy, measured in a real Chrome (`tests/hosted-ui.test.ts`).** `script-src 'self'` plus the SHA-256 of each inline script in the built page. The first real run reported one violation, `script-src eval`, on the sign-in screen: Zod 4 probes `new Function('')` to decide whether to compile parsers,
and the probe is reported even though zod catches the failure. `web/src/zod-config.ts` sets `jitless`, which skips the probe. The CSP stays free of `unsafe-eval`. `style-src` keeps `'unsafe-inline'` because CodeMirror and the preview frame write style elements.
The same test signs up with an invite code, edits, signs out (browser storage for that person is cleared), signs in and finds the edit.

**A real bug the new CLI test found.** `design new`'s description called `resumeHome()` while the command table was built, which throws in hosted mode, so `resume serve` (the image's command) would have crashed at start. The description is static now, and `tests/admin.test.ts` runs the real CLI in hosted mode.

**Linux image (measured with Docker, Debian bookworm, Chromium 156, poppler 22.12, running as root without Chrome's sandbox).**
- `tests/{export,spaces,preview-parity,render-hardening,ats-compare,rich,paginate}.test.ts`: 114 tests pass in the container. The ATS round trip (the word-spacing and ligature findings were first measured on macOS Chrome) is clean on Linux too: `missing: []`, `extra: []`, `pdftotext -raw` matches.
- The container as built: starts, applies migrations, `/health` answers 200 for Host `healthcheck.railway.app`, signs up with the invite code, exports a PDF with an ATS report attached, writes to a root-owned volume as `node`. `docker stop` with an open event stream took 2 s.
- The builder on this Mac had no BuildKit, so the Dockerfile uses no `RUN --mount` (Railway builds the same file with BuildKit; it would only gain from cache mounts).

**Not measured yet (needs the first real deploy).** How many `X-Forwarded-For` hops Railway adds (the default `TRUST_PROXY_HOPS=1` follows Railway's documented behaviour of appending the real peer), and whether any response header limit bites on `X-RS-Report`
(hosted mode already keeps that header under about 6 KB: `extractedText` is cut to 1500 characters, then the findings, missing and extra lists are halved until it fits). Check both after deploying: see `docs/deploy-railway.md`.

## OpenCode as the hosted provider (catalog read 2026-12-04; request fields NOT yet measured against the live API)

Code: `src/core/ai-models.ts` (catalog), `src/node/ai/opencode.ts`; tests: `tests/opencode.test.ts` (a fake HTTP gateway). `resume opencode check` runs one tiny request per model and effort against the real gateway.

**Catalog.** Only these four models can be chosen, each with the effort levels OpenCode lists for it at `https://opencode.ai/inference/v1/models` (no key needed). The server validates every setting against the catalog (a strict model and effort pair), and the web pickers are built from the same list.

| Model | Wire API (OpenCode `recommended_api`) | Efforts (default) |
|---|---|---|
| `deepseek-v4.1-flash` | chat-completions | low, high, max (low) |
| `muse-ember-1.0` | responses | minimal, low, medium, high, xhigh, max (medium) |
| `gpt-6-luna` | responses | none, low, medium, high, xhigh, max (medium) |
| `claude-haiku-5-5` | messages | low, medium, high, xhigh, max (medium) |

All four report structured output. Defaults per lane: fast = DeepSeek at low, deep = Haiku at high. Haiku 5.5 rejects `temperature`, `top_p` and `top_k` and thinks by default, so none of those are sent; effort goes in `output_config.effort` and the schema in `output_config.format`.

**What is a guess until the key is tried.** OpenCode's own documentation names the endpoints and `Authorization: Bearer`, but not the request fields. The adapter uses each API's standard fields: Messages `output_config.{effort,format}`; Chat Completions `reasoning_effort` and `response_format: json_schema`;
Responses `reasoning.effort` and `text.format: json_schema`. The Messages call sends both `Authorization: Bearer` and `x-api-key`, with `anthropic-version: 2023-06-01`. Where the gateway rejects the structured-output field with a 400, the call steps down once
(json_schema, then json_object, then plain JSON asked for in the prompt) and remembers what worked for that model; the effort field is never dropped, because the picker would otherwise lie. Every wire also carries the schema in the prompt, so a gateway that ignores `response_format` still gets asked for the right shape.
OpenAI's strict mode needs every property required, so optional ones are sent as nullable and the nulls are removed from the answer before the callers' own zod check.

**How the effort picker is checked.** A fake gateway proves only that we send what we meant to send. A gateway that silently drops `reasoning_effort` / `reasoning.effort` / `output_config.effort` would still answer 200 and "pong" at every level, and the picker would do nothing.
So `resume opencode check` also sends each model one raw request with an effort no model has (`zz-not-an-effort`), bypassing the catalog and the step-down logic: a 400 or 422 means the field is read, a 200 prints `WARN ... IGNORED` and the command exits 1. With `--all-efforts` it prints each reply's raw `usage` object, where reasoning or output tokens should differ between low and max.
Both are tested against the fake gateway (`tests/opencode.test.ts`), including the real CLI process. They have not yet been run against the live gateway.

**Safety.** Redirects are refused (the key would travel with them). Replies, errors and logs never carry the key or any resume text; people see a plain sentence for 401/402/404/429/5xx, and the upstream wording stays in the server log (status and a 200-character message, with the key redacted).
The daily cap (`AI_DAILY_LIMIT_PER_USER`) is counted in Postgres before the call leaves the server. The text of a request and the resume go to OpenCode and the chosen model's provider; the sign-in screen and the model settings say so.
