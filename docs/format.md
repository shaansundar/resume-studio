# Resume markdown format

A resume is one markdown file: YAML frontmatter for the header, then `##` sections. The same file is the source of
truth for the editor, the preview, every export, and the AI and MCP tools. Anything that is not described here still
renders (as a paragraph), but only the shapes below get entry-aware layout, DOCX styles and ATS checks.

```markdown
---
name: Alex Morgan
headline: Senior Software Engineer
location: Austin, TX
email: alex.morgan@example.com
phone: +1 (555) 013-2048
links:
  - label: GitHub
    url: github.com/alexmorgan
---

## Summary

Two or three sentences. A plain paragraph.

## Experience

### Northwind Payments — Senior Software Engineer
*Mar 2021 – Present | Austin, TX (Remote)*

- Led a team of 6 to rebuild the card-authorization service, reducing p99 latency from 480 ms to 140 ms.
- Cut cloud spend by 31% by right-sizing Kubernetes workloads.

## Skills

**Languages:** Go, Python, TypeScript
**Infrastructure:** Kubernetes, Terraform, AWS
```

## Header (frontmatter)

| Key | Notes |
|---|---|
| `name` | Required. A resume without a name gets a lint error. |
| `headline` | Optional line under the name. |
| `location`, `email`, `phone` | Contact items. **The order of the keys is the order they print.** |
| `links` | List of `{label, url}`. The URL prints; the label only prints if the design has "label links" on. |
| `hidden` | List of section headings to keep in the file but leave off the resume (see "Hiding a section"). |

Unknown keys are ignored by the renderer but kept in the file.

## Sections

`## Heading`. Standard names (Summary, Experience, Education, Skills, Projects, Certifications, Publications, Awards …) are
recognised, which matters for ATS section detection, so prefer them over clever names. The academic design also accepts
Research Interests, Academic Appointments, Grants, Teaching, Talks, Service.

A section holds paragraphs, bullet lists, skill groups and entries.

### Hiding a section

To keep a section in the file but off the resume (say Projects, for one job), list its heading under `hidden:` in the header:

```yaml
hidden:
  - Projects
```

A hidden section is not drawn on the page, not in the PDF, Word, text, JSON Resume or web page exports, and not in the ATS text check. A placeholder inside it
does not block export. The Markdown export is the file without the hidden sections and without the list. Headings are matched by name, ignoring case and
spacing, so moving a section never changes it, and renaming one means changing the name in the list too (the app does this for you). A name that matches no
section is ignored. Remove the name, or use the eye in the outline, to show the section again.

## Entries

`### Organization — Role` (separator: the first spaced `—`, `–` or `|`). Right after it, an optional **meta line** with the
dates and location, in italics: `*Mar 2021 – Present | City, ST*`. A plain line is also read as a meta line when every part
looks like a date. Then bullets or paragraphs.

- Dates: pick one style (`Mar 2021` or `2021`) and keep it. The linter flags mixed styles.
- For education, put the school in the title and the degree after the dash, as in the Skills example above.

## Bullets

`- ` lists. Start with a strong verb, say what changed and by how much. The linter flags weak openers ("Responsible for…",
"Worked on…"), emoji, and resumes with no numbers at all.

## Skill groups

Outside an entry, a list or paragraph whose lines start with `**Label:**` becomes a skill group, laid out inline or in a
hanging label column depending on the design.

## Placeholders

Never invent employers, dates or metrics. If a number is missing, write a visible placeholder such as `[X%]` or `[N users]`.
**Export is blocked while any placeholder remains**, so a made-up gap cannot reach a recruiter by accident.

## What survives parsing

Images and tables are dropped with a diagnostic (they break ATS parsing). Links keep their text and URL. Inline
`**bold**` and `*italic*` are kept. HTML is ignored.
