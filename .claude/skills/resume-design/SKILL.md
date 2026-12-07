---
name: resume-design
description: Create, tweak and verify resume designs and edit resume content in Resume Studio (the local resume editor in this repo). Use when the user asks for a new resume design or template, wants a resume restyled (fonts, margins, spacing, colors, layout), asks to tailor or edit a resume, to fit it on one page, or to check that it is ATS-friendly. Works through the resume-studio MCP tools, or the `resume` CLI and plain files when MCP is not connected.
---

# Resume Studio: designing and editing

Resumes and designs are plain files in `~/Resumes` (override with `RESUME_HOME`). The app, if open, hot-reloads them.

## Designing a resume look (the loop)

1. `get_design_schema` once: it returns the JSON Schema, the ATS-safe ranges, the font list, and the CSS class hooks.
2. `get_design` on the closest built-in (`classic`, `modern`, `compact`, `executive`, `minimal-serif`, `academic-cv`, `consulting`), then
   `save_design` under a new id with your changes. **Every key has a default, so send only what differs** (plus a `name`).
3. `preview` with `designId` (and a `slug` to see it on a real resume). It returns page images: **look at them** and judge
   hierarchy, rhythm, and whether anything collides. Do not trust the numbers alone.
4. `ats_check` with the same `designId`. It renders a PDF, reads the text back out like an applicant tracking system, and
   compares it with the source. It must pass.
5. Iterate 2 to 4 until it looks right and passes. Then `set_resume_design` to apply it to a resume.

CLI equivalent: `resume design new <id> --from classic` (edits `~/Resumes/designs/<id>/design.json`), `resume design validate <id>`,
`resume preview <slug> -o dir`, `resume export <slug> pdf` (prints the ATS report).

### What makes a design good here

- Hierarchy through size, weight and space, not decoration. One accent color at most.
- `emphasis.color: "highlight"` paints skill labels and **bold** text with `colors.highlight` (default `text`, so nothing changes unless asked).
  Treat it as the accent: reuse the same color, and it is contrast-checked like any text. Labelled rows (`- **Label:** text`, a list) in a
  `skills.layout: "hanging"` design are the `consulting` look.
- Name 22 to 30 pt, section titles 10.5 to 12 pt, body 10 to 11 pt. Line height 1.25 to 1.4.
- Spacing tokens (`spacing.*`) control all gaps. Do not fight them with `extraCss` margins; preview, PDF and DOCX would disagree.
- `extraCss` is a last resort. Class hooks are in `get_design_schema` (`.rs-name`, `.rs-section-title`, `.rs-bullet` …).

### ATS rules (enforced; `save_design` refuses errors and clamps ranges)

Single column, real text, source order = reading order. No columns, floats, absolute positioning, tables, hidden or
transparent text, rotated text, images, `url()` or gradients. Body at least 9.5 pt, margins at least 0.4 in,
letter-spacing 0 to 0.04 em. Text contrast at least 4.5:1 against the page color.

## Editing resume content

Read `docs/format.md` for the markdown shape. Then:

1. `get_resume` returns the markdown, a `hash`, and lint findings.
2. `update_resume` with anchored operations (`replace`, `insert_after`, `insert_before`, `delete`), each naming an **exact,
   unique** snippet of the current text. Pass the `hash` as `baseHash`. All operations apply or none do. If it reports a
   stale hash, re-read and redo the edit against the new text. Prefer several small operations to one large rewrite.
3. After content changes run `preview` and, before sending anywhere, `ats_check`.

### Honesty rules (not negotiable)

- **Never invent** employers, titles, dates, degrees, numbers or technologies. Rewrite and sharpen what is there.
- If a stronger bullet needs a number you do not have, write a visible placeholder like `[X%]`. Export is blocked until the
  user fills it in. Say in your reply which placeholders you added.
- When tailoring to a job description, reorder and re-emphasise real experience; do not claim skills the resume does not support.
- To leave a section off one variant without deleting it, list its heading under `hidden:` in the header (see `docs/format.md`). Prefer that to cutting content the user may want back.

## Per-job variants

`fork_variant` copies a resume and keeps the job description in `job.md`. Tailor the variant, never the master. Variants
remember their master (`parentSlug`).

## Fitting to a page count

`set_resume_design` with `designOverrides`, tightening in this order: `spacing.*`, `lineHeight` (not below 1.15), margins
(not below 0.5 in), then body size (not below 10 pt). Check with `preview`; the preview shows the real page count.

## Export

`export` writes into `~/Resumes/exports` (or `outDir`) and returns the ATS report. Formats: `pdf`, `docx` (Word-safe
fonts), `docx-visual` (embeds the design's fonts), `txt`, `md`, `json` (JSON Resume), `html`. A failing ATS check or
blocking lint finding is something to report to the user, not to work around with `force`.
