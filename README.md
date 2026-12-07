# Resume Studio

A local, AI-first resume editor. Edit on the left, see the real pages on the right, export an ATS-safe PDF or Word file.
Your resumes are plain files in `~/Resumes`. Nothing leaves your machine except the text you send to the AI when you ask it to help.
It can also run as a hosted site for several people, each with a private account: see [Hosting it for other people](#hosting-it-for-other-people).

## Run it

```sh
pnpm install
pnpm build:web && pnpm start     # http://127.0.0.1:8891
pnpm dev                         # same app with hot reload, for working on the code
```

Needs Node 24+, Google Chrome (it draws the PDF), and the `claude` CLI (Claude Code) or the `agy` CLI (Antigravity) if you want the AI features. Install poppler
(`brew install poppler`) to enable the strictest ATS text check. `RESUME_HOME` moves the files, `RESUME_PORT` moves the port.

## Writing

The left pane has two views of the same document, with one undo history shared by both and by every design change.

- **Markdown** is the source. The format is short and documented in `docs/format.md`.
- **Typist** is for people who would rather not touch markdown: fields for name, headline, links, organization, role and dates,
  and formatted text for bullets. Enter adds a bullet, Backspace on an empty one removes it, `⌘B` / `⌘I` and the link button format text,
  and each bullet, entry and section can be moved or removed. Skills are tags: click one to edit it (Enter saves, Escape cancels, clearing it removes it),
  and move a whole skill group up or down. It edits only the text it changed, so the rest of your markdown is never rewritten.

Clicking anything on a page jumps to its source. The outline (top left) lists sections and entries; hover a section to move it up or down, or to hide it from the resume.
A hidden section stays in your file, listed under `hidden:` in the header, and is left out of the preview, the PDF, Word and every other export.

## Design

The Design tab controls page size (Letter, A4), margins, fonts, sizes, colors and every spacing token, with seven built-in designs and
"Fit to 1 or 2 pages". A highlight color (Design, Color) tints skill labels and **bold** text; Consulting uses it by default. Drag the margin guides on the page. Values are held inside ATS-safe ranges, so a slider cannot produce a layout parsers
choke on. The preview and the PDF run the same layout code, so they match page for page.

## AI

AI runs through a command-line tool you are already signed in to, or through OpenCode's cloud API. Pick the provider in the Copilot's settings (the sliders icon):

- **Claude Code** (default): the `claude` command. Usage counts against your Claude plan.
- **Antigravity**: the `agy` command, with its own model list (read from `agy models`) for quick edits and for tailoring, import and cover letters. Every Copilot
  feature works on it. Replies take longer (roughly 15 to 20 s for an edit; the defaults were chosen by timing, see `docs/decisions.md`).
  agy is a coding agent that can run commands and write files on its own, so Resume Studio switches all of that off for every request and checks it did.
  One thing cannot be switched off: agy's web search. See `docs/decisions.md` before you point it at text you do not trust.
  agy keeps a copy of every conversation, a transcript and a debug log; Resume Studio deletes those of its own requests afterwards.

- **OpenCode** (cloud): set `OPENCODE_API_KEY` before starting the app and it appears as a third choice. Pick one of four models for quick edits and one for tailoring, import and cover letters,
  each with an effort level: `deepseek-v4.1-flash`, `muse-ember-1.0`, `gpt-6-luna` or `claude-haiku-5-5` (the effort levels each accepts are listed in the picker, and in `docs/decisions.md`).
  No other model can be selected. It is the only provider on a hosted site. The text of your request and resume goes to OpenCode.

- **Copilot**: ask for an edit or a critique. Changes arrive as per-hunk suggestions you accept or reject; accepting is one undo step.
  It is told never to invent employers, dates or numbers, and uses visible placeholders such as `[X%]` instead. Export is blocked until they are filled in.
- **Selection actions** (the floating bar) work in the Markdown view.
- **Job** tab: paste a job description to get a requirements list, a keyword gap and a match score. The score is computed locally from the
  requirements, so it is stable and explainable.
- **Import** a PDF, Word file or pasted text, **Interview** mode that asks you questions and writes the draft, and a **cover letter** from the same job description.
- **LinkedIn**: paste your profile link into the Copilot (or use "Fill this in from my LinkedIn profile"). It reads your profile and its Experience, Education,
  Skills, Certifications and Projects pages in your own Chrome through Claude in Chrome, then proposes the resume as suggestions you accept or dismiss: it builds a blank
  resume, or compares and fills gaps in one that already has content. Needs Claude Code, Chrome open with the Claude in Chrome extension signed in, and you signed in to LinkedIn
  (Resume Studio never types your password). It is read-only and can open only those pages of that one profile; see `docs/decisions.md` for how that is enforced.
  Stopping a read, or one that times out, can leave its LinkedIn tab open in Chrome; close it yourself. If the open resume is the built-in sample, it starts a new blank one instead of touching the sample.
  Automated reading may be against LinkedIn's terms, so use it on your own profile. The no-browser route is LinkedIn's More, Save to PDF, then Import.

Expect 5 to 15 seconds per request. Fast actions use Haiku and import and tailoring use Opus; change them in `~/Resumes/settings.json`
(`ai.fastModel`, `ai.deepModel`).

## Hosting it for other people

`RESUME_MODE=hosted` turns the same app into a multi-user site: sign-up and sign-in with email and password (sign-up needs an invite code you set), one private folder per account,
the OpenCode provider only (no `claude`, `agy` or LinkedIn reader is ever started), a daily AI allowance per person, and per-account storage limits. Accounts, sessions and usage live in Postgres; resumes live on a volume.
There is no email: you reset a forgotten password from inside the service. The repository ships a `Dockerfile` and a `railway.toml` for [Railway](https://railway.com);
`docs/deploy-railway.md` has the variables, the steps and the admin commands (`resume user list | create | reset-password | disable | enable`, `resume opencode check`).
Local mode is untouched by all of this.

## ATS

Built-in designs are single column with real text. Export runs the file back through text extraction, the way a parser would,
and reports missing, doubled or reordered words. DOCX is native Word styles (no tables), with a "match the design" variant that embeds each font's regular face and uses exact spacing. Bold and italic fall back to Word's own styling, and Word's layout will never match the PDF exactly.
Also available: plain text, Markdown, JSON Resume and a standalone web page.

## Use it from Claude Code

The files are the interface, and there are three ways in.

- **MCP server** (`resume-studio`): list and edit resumes, create designs, render previews and run the ATS check.
  This repo's `.mcp.json` registers it for this folder; Claude Code asks you to approve it the first time. `pnpm resume mcp-config`
  prints the command that makes it available everywhere. Nothing is changed for you.
- **Skill**: `.claude/skills/resume-design` teaches Claude the create, preview, iterate, check loop.
- **CLI**: `pnpm resume list | new | export | lint | preview | design new|validate|schema`.

If the app is open while Claude changes a file, the page updates. If you have unsaved edits, you get a banner to take theirs or keep yours,
and nothing is overwritten silently.

To keep the app running in the background, `pnpm resume service print-plist` prints a LaunchAgent. It is never installed for you.

## Keys

`⌘K` command palette · `⌘S` save · `⌘Z` / `⇧⌘Z` undo, redo · `⌘\` toggle the side panel · `⇧⌘E` export PDF

## Develop

`pnpm test` (Vitest; the real-Chrome tests need Google Chrome, and `tests/hosted-ui.test.ts` and `tests/local-ui.test.ts` need `pnpm build:web` first) · `pnpm typecheck`. Architecture notes and the findings behind the ATS rules
are in `CLAUDE.md` and `docs/decisions.md`. `scripts/contact-sheet.ts` renders every design into one image for a visual check.

The local server spawns `claude` or `agy` and writes under your Resumes folder, so every route checks the Host and Origin headers and a per-launch token.
