/**
 * Reference text for people (and Claude) writing designs. Served by the `get_design_schema` MCP tool
 * and the `resume design schema` command, and mirrored in the bundled skill.
 */
export const CSS_HOOKS = `Every class below lives under .rs-root; extraCss is nested there automatically, so write plain selectors.
Structure:    .rs-page > .rs-box > .rs-content > .rs-atom (every block is one .rs-atom; the paginator moves whole atoms between pages)
Header:       .rs-header  .rs-name  .rs-headline  .rs-contact  .rs-ci (one contact item)
Sections:     .rs-section-title
Entries:      .rs-entry-head  .rs-title  .rs-subtitle  .rs-dates  .rs-loc  .rs-meta  .rs-tsep (separator in the inline layout)
Content:      .rs-p (paragraph)  .rs-bullet (list item)  .rs-btext (bullet text)  .rs-skill-row  .rs-skill-label  .rs-skill-items
Running head: .rs-running (pages 2+ when runningHeader.enabled)
Inline:       strong, em, a
Spacing is controlled by design.spacing.* tokens (applied as --gap on each atom). Do not set margins on .rs-atom;
use the tokens, or the live preview, PDF and DOCX will disagree.`;

export const ATS_RULES = `ATS-safe rules (enforced by clamping and linting; a design that breaks the errors cannot be saved):
- One column, real text, reading order = source order. No columns/float/absolute/grid/table in extraCss.
- No hidden or transparent text, no rotated text, no images, url(), @import or gradients.
- Body 9.5pt or larger; margins 0.4in or more; letter-spacing 0 to 0.04em (wide spacing splits words into letters).
- Contrast of every text color against the page background at least 4.5:1 (3:1 is the hard floor).
- Ligatures are always disabled so words like "office" extract cleanly.
Iterate with: save_design -> preview (look at the PNG) -> ats_check, until the round-trip passes.`;
