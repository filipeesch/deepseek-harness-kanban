import { describe, expect, it } from 'vitest';
import { mergeDraftWrite, sameDraftContent } from '../../src/questions/draft-merge.js';
import type { QuestionDraftContent } from '../../src/shared/types.js';

function draft(overrides: Partial<QuestionDraftContent> = {}): QuestionDraftContent {
  return {
    draftRevision: 1,
    answers: {},
    generalNotes: '',
    active: { kind: 'page', callId: 'call-1' },
    ...overrides,
  };
}

describe('mergeDraftWrite', () => {
  it('keeps a current answer when a lagging view carries a larger counter but an older page stamp', () => {
    const current = draft({ draftRevision: 5, answers: { 'call-1': { choices: ['Remote'], text: '', other: '', notes: 'Current.', revision: 1 } } });
    const stale = draft({ draftRevision: 6, answers: { 'call-1': { choices: ['Local'], text: '', other: '', notes: 'Older view.', revision: 0 } } });
    const merged = mergeDraftWrite(current, stale);
    expect(merged.answers['call-1']).toMatchObject({ choices: ['Remote'], notes: 'Current.', revision: 1 });
    expect(merged.draftRevision).toBe(5);
  });

  it('keeps the stored content for a same-version write with different content', () => {
    const current = draft({ draftRevision: 5, answers: { 'call-1': { choices: ['Remote'], text: '', other: '', notes: '', revision: 0 } } });
    const stale = draft({ draftRevision: 5, answers: { 'call-1': { choices: ['Local'], text: '', other: '', notes: '', revision: 0 } } });
    expect(mergeDraftWrite(current, stale).answers['call-1']!.choices).toEqual(['Remote']);
  });

  it('applies an ordinary slide-only save at the same content version', () => {
    const current = draft({ draftRevision: 5, answers: { 'call-1': { choices: ['Remote'], text: '', other: '', notes: '', revision: 0 } }, active: { kind: 'page', callId: 'call-1' } });
    const navigation = { ...current, active: { kind: 'notes' as const } };
    const merged = mergeDraftWrite(current, navigation);
    expect(merged.active).toEqual({ kind: 'notes' });
    expect(merged.answers['call-1']!.choices).toEqual(['Remote']);
    expect(sameDraftContent(current, navigation)).toBe(true);
  });

  it('replaces a page answer only when its page revision is current or newer', () => {
    const current = draft({ draftRevision: 5, answers: { 'call-1': { choices: ['Remote'], text: '', other: '', notes: '', revision: 1 } } });
    const newer = draft({ draftRevision: 6, answers: { 'call-1': { choices: ['Local'], text: '', other: '', notes: 'Changed.', revision: 1 } } });
    expect(mergeDraftWrite(current, newer).answers['call-1']).toMatchObject({ choices: ['Local'], notes: 'Changed.' });
  });

  it('preserves current answers omitted by a stale write and keeps its new ones', () => {
    const current = draft({ draftRevision: 5, answers: {
      'call-1': { choices: ['Remote'], text: '', other: '', notes: '', revision: 1 },
      'call-2': { choices: [], text: 'Kept.', other: '', notes: '', revision: 1 },
    } });
    const stale = draft({ draftRevision: 3, answers: { 'call-3': { choices: [], text: 'New.', other: '', notes: '', revision: 0 } } });
    const merged = mergeDraftWrite(current, stale);
    expect(merged.answers['call-1']).toMatchObject({ choices: ['Remote'] });
    expect(merged.answers['call-2']).toMatchObject({ text: 'Kept.' });
    expect(merged.answers['call-3']).toMatchObject({ text: 'New.' });
  });

  it('keeps a revised answer and its attachments when a higher-counter stale view omits it', () => {
    const current = draft({ draftRevision: 5, answers: { 'call-1': { choices: ['Remote'], text: '', other: '', notes: 'Current.', revision: 1 } }, generalNotes: 'Keep these notes.', pageAttachments: { 'call-1': [{ id: 'file-1', name: 'spec.pdf', bytes: 3 }] } });
    const stale = draft({ draftRevision: 7, active: { kind: 'notes' }, generalNotes: 'Stale content.' });
    const merged = mergeDraftWrite(current, stale);
    expect(merged.answers).toEqual(current.answers);
    expect(merged.pageAttachments).toEqual(current.pageAttachments);
    expect(merged.generalNotes).toBe(current.generalNotes);
    expect(merged.active).toEqual({ kind: 'notes' });
    expect(merged.draftRevision).toBe(5);
    const next = mergeDraftWrite(merged, { ...current, draftRevision: 6, generalNotes: 'New notes.', answers: { 'call-1': { ...current.answers['call-1']!, choices: [] } } });
    expect(next.answers['call-1']!.choices).toEqual([]);
    expect(next.generalNotes).toBe('New notes.');
  });

  it('keeps the current attachments and general notes for a stale write', () => {
    const current = draft({
      draftRevision: 5,
      generalNotes: 'Current general notes.',
      roundAttachments: [{ id: 'file-1', name: 'spec.pdf', bytes: 3 }],
      attachmentOrder: ['file-1'],
    });
    const stale = draft({ draftRevision: 4, generalNotes: 'Older general notes.' });
    const merged = mergeDraftWrite(current, stale);
    expect(merged.generalNotes).toBe('Current general notes.');
    expect(merged.roundAttachments).toEqual([{ id: 'file-1', name: 'spec.pdf', bytes: 3 }]);
    expect(merged.attachmentOrder).toEqual(['file-1']);
  });
});
