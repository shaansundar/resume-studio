import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { JobAnalysis } from '../src/core/match';
import { SAMPLE_RESUME_MD } from '../src/core/samples';
import { Change, Questions, Review } from '../web/src/ai/AddPointDialog';
import type { AddFlow, AddPoint, Message } from '../web/src/ai/store';

// Server-rendered markup: no interactions, but it proves the dialog's pieces render without error and show the right controls.

const INFRA = '- **Infrastructure:** Kubernetes, Terraform, AWS, PostgreSQL, Kafka';
const LANGS = '- **Languages:** Go, Python, TypeScript, SQL';
const pulumi: AddPoint = { text: 'Infrastructure as code with Pulumi', kind: 'must', keywords: ['Pulumi'] };
const rust: AddPoint = { text: 'Experience with Rust', kind: 'nice', keywords: ['Rust'] };
const analysis: JobAnalysis = { requirements: [{ text: pulumi.text, kind: 'must', keywords: pulumi.keywords }, { text: rust.text, kind: 'nice', keywords: rust.keywords }], keywords: [] };

const hunk = (id: number, before: string, after: string, extra: object = {}) => ({ id, op: 'replace' as const, before, after, proposed: after, status: 'pending' as const, ...extra });
const message = (hunks: ReturnType<typeof hunk>[], ops: any[]): Message => ({ id: 'm1', role: 'assistant', kind: 'add', text: 'Pulumi went on your Skills line.', proposal: { ops, hunks, dropped: [] } });
const flow = (points: AddPoint[]): AddFlow => ({ points, phase: 'review', start: 0, messageId: 'm1' });
const two = message([hunk(0, INFRA, `${INFRA}, Pulumi`), hunk(1, LANGS, `${LANGS}, Rust`)], [{ op: 'replace', find: INFRA, replace: `${INFRA}, Pulumi` }, { op: 'replace', find: LANGS, replace: `${LANGS}, Rust` }]);

const review = (msg: Message, f: AddFlow) => renderToStaticMarkup(h(Review, { msg, flow: f, markdown: SAMPLE_RESUME_MD, analysis }));

describe('the review of several points', () => {
  const html = review(two, flow([pulumi, rust]));

  it('gives every change a switch and an editor, and counts them on the button', () => {
    expect(html.match(/Include/g)).toHaveLength(2);
    expect(html.match(/>Edit</g)).toHaveLength(2);
    expect(html).toContain('Add 2 changes');
    expect(html).toContain('Discard');
  });

  it('shows what the resume would cover with all of them applied', () => {
    expect(html).toContain('With these changes');
    expect(html).toContain(pulumi.text);
    expect(html).toContain(rust.text);
    expect(html).not.toContain('not counted');
  });
});

describe('the review of one point', () => {
  it('has no switch, says "Add to resume", and warns when the wording would not be counted', () => {
    const ok = review(message([hunk(0, INFRA, `${INFRA}, Pulumi`)], [{ op: 'replace', find: INFRA, replace: `${INFRA}, Pulumi` }]), flow([pulumi]));
    expect(ok).not.toContain('Include');
    expect(ok).toContain('Add to resume');
    expect(ok).not.toContain('will not count');

    const off = review(message([hunk(0, INFRA, `${INFRA}, infrastructure automation`)], [{ op: 'replace', find: INFRA, replace: `${INFRA}, infrastructure automation` }]), flow([pulumi]));
    expect(off).toContain('The match checker will not count');
  });

  it('marks an edited change, and will not let an empty one through', () => {
    const edited = review(message([hunk(0, INFRA, `${INFRA}, Pulumi, AWS CDK`, { proposed: `${INFRA}, Pulumi` })], [{ op: 'replace', find: INFRA, replace: `${INFRA}, Pulumi, AWS CDK` }]), flow([pulumi]));
    expect(edited).toContain('Edited');
    const empty = review(message([hunk(0, INFRA, '', { proposed: `${INFRA}, Pulumi` })], [{ op: 'replace', find: INFRA, replace: '' }]), flow([pulumi]));
    expect(empty).toContain('Write something, or leave this change out.');
    expect(empty).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Add to resume/s);
  });

  it('does not offer to edit a deletion', () => {
    const del = message([hunk(0, INFRA, '', { op: 'delete' })], [{ op: 'delete', find: INFRA }]);
    expect(review(del, flow([pulumi]))).not.toContain('>Edit<');
  });
});

describe('the questions', () => {
  it('one question: one box, "Send answer"', () => {
    const html = renderToStaticMarkup(h(Questions, { questions: [{ about: pulumi.text, question: 'Which role used it?' }] }));
    expect(html).toContain('Which role used it?');
    expect(html.match(/<textarea/g)).toHaveLength(1);
    expect(html).toContain('Send answer');
    expect(html).not.toContain('A few questions');
    expect(html).toContain('Skip, use your best guess');
  });

  it('several: a box each, labelled by the point it is about, and "Send answers" that waits for an answer', () => {
    const html = renderToStaticMarkup(h(Questions, { questions: [{ about: pulumi.text, question: 'Which role used it?' }, { about: rust.text, question: 'At work or on your own?' }] }));
    expect(html.match(/<textarea/g)).toHaveLength(2);
    expect(html).toContain('A few questions');
    expect(html).toContain(pulumi.text);
    expect(html).toContain(rust.text);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Send answers/);
  });
});

describe('one change', () => {
  const props = { messageId: 'm1', hunk: hunk(0, INFRA, `${INFRA}, Pulumi`), many: true, onInclude: () => {}, onEditing: () => {} };

  it('shows the editor with the text to edit while it is open and included', () => {
    const html = renderToStaticMarkup(h(Change, { ...props, included: true, editing: true }));
    expect(html).toContain('<textarea');
    expect(html).toContain('Done');
    expect(html).toContain('Enter starts a new line');
  });

  it('a change switched off has no editor and no Edit button, even if the editor was open', () => {
    const html = renderToStaticMarkup(h(Change, { ...props, included: false, editing: true }));
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain('>Done<');
    expect(html).not.toContain('>Edit<');
  });
});
