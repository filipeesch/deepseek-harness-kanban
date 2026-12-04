import { describe, expect, it } from 'vitest';
import { parseHubSkillDocument } from '../../src/host/hub-skills/frontmatter.js';

function document(frontmatter: string, body = 'Do the thing.\n'): string {
  return ['---', frontmatter, '---', '', body].join('\n');
}

describe('Hub skill frontmatter', () => {
  it('parses a complete definition and trims the body', () => {
    const parsed = parseHubSkillDocument([
      '---',
      'name: review',
      'description: Review a change',
      'whenToUse: When a change needs review',
      'metadata:',
      '  owner: team-core',
      '---',
      '',
      'Step one.',
      '',
    ].join('\n'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.skill).toEqual({
      name: 'review',
      description: 'Review a change',
      whenToUse: 'When a change needs review',
      invocation: { modelInvocable: true, userInvocable: true },
      metadata: { owner: 'team-core' },
      content: 'Step one.',
    });
  });

  it('reads CRLF documents', () => {
    const parsed = parseHubSkillDocument('---\r\nname: review\r\ndescription: Review\r\n---\r\n\r\nBody.\r\n');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.skill.content).toBe('Body.');
  });

  it('honours the canonical invocation switches', () => {
    const parsed = parseHubSkillDocument(document('name: review\ndescription: Review\ndisable-model-invocation: true\nuser-invocable: false'));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.skill.invocation).toEqual({ modelInvocable: false, userInvocable: false });
  });

  it('accepts the string and numeric boolean spellings the pinned host accepts', () => {
    const parsed = parseHubSkillDocument(document('name: review\ndescription: Review\ndisable-model-invocation: "yes"\nuser-invocable: 0'));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.skill.invocation).toEqual({ modelInvocable: false, userInvocable: false });
  });

  it('refuses the camel-case switches the pinned host removed', () => {
    for (const key of ['disableModelInvocation', 'modelInvocable', 'userInvocable']) {
      const parsed = parseHubSkillDocument(document('name: review\ndescription: Review\n' + key + ': true'));
      expect(parsed).toEqual({ ok: false, defect: 'invocation-invalid' });
    }
  });

  it('refuses an invalid invocation value', () => {
    const parsed = parseHubSkillDocument(document('name: review\ndescription: Review\ndisable-model-invocation: maybe'));
    expect(parsed).toEqual({ ok: false, defect: 'invocation-invalid' });
  });

  it('refuses a document without frontmatter', () => {
    expect(parseHubSkillDocument('Just instructions.')).toEqual({ ok: false, defect: 'frontmatter-missing' });
    expect(parseHubSkillDocument('---\nname: review\n')).toEqual({ ok: false, defect: 'frontmatter-missing' });
  });

  it('refuses malformed YAML and non-mapping frontmatter', () => {
    expect(parseHubSkillDocument(document('name: [review'))).toEqual({ ok: false, defect: 'frontmatter-invalid' });
    expect(parseHubSkillDocument(document('- review'))).toEqual({ ok: false, defect: 'frontmatter-invalid' });
    expect(parseHubSkillDocument(document('plain text'))).toEqual({ ok: false, defect: 'frontmatter-invalid' });
  });

  it('requires a kebab-case name and a description', () => {
    expect(parseHubSkillDocument(document('name: \'\'\ndescription: Review'))).toEqual({ ok: false, defect: 'name-missing' });
    expect(parseHubSkillDocument(document('name: Review Skill\ndescription: Review'))).toEqual({ ok: false, defect: 'name-invalid' });
    expect(parseHubSkillDocument(document('name: review'))).toEqual({ ok: false, defect: 'description-missing' });
    expect(parseHubSkillDocument(document('name: review\ndescription: \'\''))).toEqual({ ok: false, defect: 'description-missing' });
  });

  it('refuses a non-mapping metadata field', () => {
    expect(parseHubSkillDocument(document('name: review\ndescription: Review\nmetadata: [a, b]'))).toEqual({ ok: false, defect: 'metadata-invalid' });
  });

  it('parses an empty body without failing', () => {
    const parsed = parseHubSkillDocument(document('name: review\ndescription: Review', ''));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.skill.content).toBe('');
  });
});
