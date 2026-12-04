# Resume Studio

A local, AI-first resume editor. Markdown on the left, a page-accurate live preview on the right, ATS-safe PDF and DOCX
export. Resumes and designs are plain files in `~/Resumes` (override: `RESUME_HOME`).

## Run

- `pnpm dev` — app with hot reload on http://127.0.0.1:8891 (`RESUME_PORT` to change)
- `pnpm build:web && pnpm start` — production mode
- `pnpm test` / `pnpm typecheck`
- `pnpm resume <command>` — CLI (`list`, `new`, `export`, `lint`, `preview`, `design new|validate|schema`, `service print-plist`; hosted only: `user list|create|reset-password|disable|enable`, `opencode check`)
- Hosted mode (`RESUME_MODE=hosted`, Docker/Railway): `docs/deploy-railway.md`. Tests for it boot a real server on PGlite (`tests/hosted-helpers.ts`), no Postgres needed.
- MCP server: `./bin/resume-mcp.mjs` (project `.mcp.json` registers it as `resume-studio`)

## Working on resumes and designs

Use the **resume-design** skill (`.claude/skills/resume-design/SKILL.md`) and the `resume-studio` MCP tools. The markdown format is
in `docs/format.md`. Never invent employers, dates or metrics; use visible `[X%]` placeholders (export blocks on them).

## Architecture (the parts that bite)

- `src/core` is isomorphic (no `fs`): format parser, design schema and ATS bounds, atoms + paginator, ATS lint.
- **One renderer.** `src/core/render` is bundled by esbuild (`browser-entry.ts`) and runs in the live preview iframe *and* in
  headless Chrome for PDF. "Preview == PDF" holds by construction; `tests/preview-parity.test.ts` guards it. Never add a second layout path.
- Spacing uses `margin-top: var(--gap)` on flat atoms (no margin collapse), so the paginator can measure exactly.
- **ATS safety is enforced, not advised.** Slider bounds, `clampDesign`, `lintDesign`/`lintExtraCss`, and a real extraction round-trip
  (`src/node/ats.ts`, pdfjs plus poppler's strict `-raw` mode). Findings from building it are in `docs/decisions.md`; read them before
  touching fonts, spacing or bullets (web fonts emit no space glyphs without `word-spacing`; flex containers eat edge whitespace).
- Files are the source of truth. Saves carry a base hash (`src/node/store.ts`); a stale hash is a 409, never an overwrite.
  The app's own saves echo through the file watcher; `web/src/store.ts` ignores them by hash (tested in `tests/store-sync.test.ts`).
- **One undo stack.** The design (chosen design, tweaks, per-element overrides) lives in the CodeMirror state next to the text
  (`web/src/editor/state.ts`, `invertedEffects`), so typing, sliders, AI accepts and external edits undo together.
- **Three AI providers, one entry point.** Tasks call `runAiJson` (`src/node/ai/provider.ts`), which reads `settings.json` and runs `claude` (`claude.ts`), `agy` (`agy.ts`) or the OpenCode HTTP API (`opencode.ts`). Models are
  per provider (`fastModel`/`deepModel` are Claude's, `agyFastModel`/`agyDeepModel` are agy's, `opencodeFast`/`opencodeDeep` are `{model, effort}` pairs from the catalog); the LinkedIn reader always uses Claude's `fastModel`.
- **The agy provider is boxed in by measurement; do not loosen it.** agy is a tool-capable agent that approves its own calls in print mode. Every run passes `--settings` with
  `toolPermission: strict` plus deny rules, the prompt goes on stdin only after `init` confirms strict mode, any tool step in the output kills the run, and each conversation and its
  `brain/<id>` transcript and its `log/cli-*.log` debug log are deleted by id (a bare `agy conversations clean` matches every conversation the user has, so it never runs without a checked UUID). `search_web` cannot be
  denied. Findings are in `docs/decisions.md`. Never add `--dangerously-skip-permissions`, an allow rule, or a prompt in argv.
- **The LinkedIn reader drives the user's signed-in Chrome, so it is boxed in; do not loosen it.** Default-deny policy of exact URLs (`src/node/ai/browser-policy.mjs`),
  a PreToolUse hook that fails closed and is self-tested before every run, a second check on every tool call in the output, and the page text goes to the tool-less editor.
  Findings are in `docs/decisions.md`. Never add `computer`, scripting, `browser_batch` or a host-wide allow-list.
- **Hosted mode is a second shape of the same app, and it fails closed.** `isHosted()` (`src/node/mode.ts`) gates everything: accounts in Postgres (`src/server/auth`), files under `<data>/users/<uuid>`, the OpenCode provider only.
  `resumeHome()` reads an `AsyncLocalStorage` user id and **throws in hosted mode when there is none**; never add a fallback folder or call a store function outside `runAsUser`. Hosted mode never spawns `claude`, `agy` or Chrome-for-LinkedIn,
  and `readSettings()` forces `provider: 'opencode'`. Local mode must behave exactly as before; when you add a hosted behaviour, put it behind `isHosted()` and keep a local-mode test green.
- **The security rules for design CSS can never be bypassed** (`css-unsafe-*` in `src/core/design/css-safety.ts`): they run inside `resolveDesign` at render time, `force` and the ATS route cannot skip them, `<` is rejected in `extraCss`, and Chrome blocks every request except `data:` and `about:`.
  Without these, a saved design is script execution in the server's Chrome. Chrome and poppler get no secrets in their environment in hosted mode (`src/node/env.ts`).
- **The OpenCode catalog is the only list of models** (`src/core/ai-models.ts`): settings are validated as a strict (model, effort) pair against it and the web pickers are built from it. Adding a model means adding it there, with its wire API and efforts, and a test.
  Request fields per wire API are in `src/node/ai/opencode.ts`; what is measured and what is a guess is in `docs/decisions.md`.
- Server security (`src/server/security.ts`): Host and Origin allow-list plus a per-launch token on `/api`. It spawns `claude` and writes
  under `~/Resumes`, so keep these checks on every route. Hosted mode swaps the token for session cookies (`src/server/hosted.ts`: every `/api` route except `/api/auth/*` needs a session)
  and keeps the Host/Origin allow-list, built from the public host; a non-GET request without a matching Origin is refused.

## Conventions

- TypeScript strict, ESM, Zod 4. Tests in `tests/` (Vitest). Real-Chrome tests need Google Chrome; poppler (`pdftotext`) enables the strict check.
- UI: Tailwind v4 with CSS variables for light/dark (`web/src/styles.css`). Keep the calm editorial look; no gradients, glows or emoji.
