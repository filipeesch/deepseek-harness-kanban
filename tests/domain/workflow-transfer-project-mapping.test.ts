import { describe, expect, it } from 'vitest';
import type { Project, TransferProjectCandidate } from '../../src/shared/types.js';
import { KanbanError } from '../../src/shared/errors.js';
import type { ManifestProject } from '../../src/domain/workflow-transfer/archive-format.js';
import { ignoredProjectKeys, planProjectMapping, validateProjectDecisions } from '../../src/domain/workflow-transfer/project-mapping.js';

const manifestProjects: ManifestProject[] = [
  { key: 'api', name: 'API', defaultBranch: 'main', isGit: true },
  { key: 'docs', name: 'Docs', defaultBranch: null, isGit: false },
  { key: 'tools', name: 'Tools', defaultBranch: null, isGit: false },
];
const tasks = [{ projectKey: 'api' }, { projectKey: 'api' }, { projectKey: 'docs' }];

const hubProjects: Project[] = [
  { id: 'p-api', projectKey: 'local-api', publishedKey: 'api', name: 'Local API', projectPath: '/work/api' },
  { id: 'p-docs', projectKey: 'docs', name: 'Docs', origin: 'published' },
];

describe('planProjectMapping', () => {
  it('links a project whose identity a registered project holds, by published key first', () => {
    const [api] = planProjectMapping(manifestProjects, tasks, {}, hubProjects);
    expect(api).toEqual({ key: 'api', name: 'API', taskCount: 2, scheduleCount: 0, match: { projectId: 'p-api', name: 'Local API' } });
  });

  it('matches on the local key when the project has no published key', () => {
    const result = planProjectMapping(manifestProjects, tasks, {}, [{ id: 'p-tools', projectKey: 'tools', name: 'T', projectPath: '/work/tools' }]);
    expect(result.find(item => item.key === 'tools')!.match).toEqual({ projectId: 'p-tools', name: 'T' });
  });

  it('does not match a project through its local key when it publishes under another identity', () => {
    const result = planProjectMapping([{ key: 'local-api', name: 'X', defaultBranch: null, isGit: false }], [], {}, hubProjects);
    expect(result[0]!.match).toBeNull();
  });

  it('never matches a published placeholder and reports it unmatched', () => {
    const [, docs] = planProjectMapping(manifestProjects, tasks, {}, hubProjects);
    expect(docs).toMatchObject({ key: 'docs', taskCount: 1, match: null });
  });

  it('counts tasks and schedules per identity, from a record or a map', () => {
    const fromRecord = planProjectMapping(manifestProjects, tasks, { docs: 2 }, hubProjects);
    expect(fromRecord.map(item => [item.key, item.taskCount, item.scheduleCount])).toEqual([['api', 2, 0], ['docs', 1, 2], ['tools', 0, 0]]);
    const fromMap = planProjectMapping(manifestProjects, tasks, new Map([['tools', 3]]), hubProjects);
    expect(fromMap.find(item => item.key === 'tools')!.scheduleCount).toBe(3);
  });

  it('keeps the archive order', () => {
    expect(planProjectMapping(manifestProjects, tasks, {}, []).map(item => item.key)).toEqual(['api', 'docs', 'tools']);
  });
});

describe('validateProjectDecisions', () => {
  const candidates: TransferProjectCandidate[] = [
    { key: 'api', name: 'API', taskCount: 2, scheduleCount: 0, match: { projectId: 'p-api', name: 'Local API' } },
    { key: 'docs', name: 'Docs', taskCount: 1, scheduleCount: 0, match: null },
    { key: 'tools', name: 'Tools', taskCount: 0, scheduleCount: 0, match: null },
  ];
  const codeOf = (action: () => unknown): string | undefined => { try { action(); } catch (error) { return error instanceof KanbanError ? error.code : 'other'; } return undefined; };

  it('asks for a decision on every unmatched project that brings tasks', () => {
    expect(codeOf(() => validateProjectDecisions(candidates, []))).toBe('TRANSFER_PROJECT_UNMAPPED');
    try { validateProjectDecisions(candidates, []); } catch (error) { expect((error as KanbanError).details).toEqual({ keys: ['docs'] }); }
  });

  it('asks for a decision on an unmatched project that only brings schedules', () => {
    const only = [{ key: 'tools', name: 'Tools', taskCount: 0, scheduleCount: 1, match: null }];
    expect(codeOf(() => validateProjectDecisions(only, []))).toBe('TRANSFER_PROJECT_UNMAPPED');
  });

  it('needs no decision for a matched project and links it', () => {
    const resolved = validateProjectDecisions(candidates, [{ key: 'docs', action: 'ignore' }]);
    expect(resolved).toEqual([{ key: 'api', action: 'link', projectId: 'p-api' }, { key: 'docs', action: 'ignore' }, { key: 'tools', action: 'ignore' }]);
  });

  it('adopts an unmatched project from an absolute folder', () => {
    const resolved = validateProjectDecisions(candidates, [{ key: 'docs', action: 'adopt', path: '/work/docs' }]);
    expect(resolved[1]).toEqual({ key: 'docs', action: 'adopt', path: '/work/docs' });
  });

  it('lets a person ignore a matched project explicitly', () => {
    expect(validateProjectDecisions(candidates, [{ key: 'api', action: 'ignore' }, { key: 'docs', action: 'ignore' }])[0]).toEqual({ key: 'api', action: 'ignore' });
  });

  it('refuses a decision naming an unknown key', () => {
    expect(codeOf(() => validateProjectDecisions(candidates, [{ key: 'nope', action: 'ignore' }, { key: 'docs', action: 'ignore' }]))).toBe('TRANSFER_PROJECT_DECISION_INVALID');
  });

  it('refuses a second decision for the same key', () => {
    expect(codeOf(() => validateProjectDecisions(candidates, [{ key: 'docs', action: 'adopt', path: '/a' }, { key: 'docs', action: 'adopt', path: '/b' }]))).toBe('TRANSFER_PROJECT_DECISION_INVALID');
    expect(codeOf(() => validateProjectDecisions(candidates, [{ key: 'docs', action: 'ignore' }, { key: 'docs', action: 'ignore' }]))).toBe('TRANSFER_PROJECT_DECISION_INVALID');
  });

  it('refuses a relative or empty adopt path', () => {
    expect(codeOf(() => validateProjectDecisions(candidates, [{ key: 'docs', action: 'adopt', path: 'relative/dir' }]))).toBe('TRANSFER_PROJECT_DECISION_INVALID');
    expect(codeOf(() => validateProjectDecisions(candidates, [{ key: 'docs', action: 'adopt', path: '  ' }]))).toBe('TRANSFER_PROJECT_DECISION_INVALID');
  });

  it('refuses to adopt a project that already links to a destination project', () => {
    expect(codeOf(() => validateProjectDecisions(candidates, [{ key: 'api', action: 'adopt', path: '/work/other' }, { key: 'docs', action: 'ignore' }]))).toBe('TRANSFER_PROJECT_DECISION_INVALID');
  });

  it('refuses two identities adopted into one folder', () => {
    const both = [candidates[1]!, { key: 'tools', name: 'Tools', taskCount: 1, scheduleCount: 0, match: null }];
    expect(codeOf(() => validateProjectDecisions(both, [{ key: 'docs', action: 'adopt', path: '/work/x' }, { key: 'tools', action: 'adopt', path: '/work/x/' }]))).toBe('TRANSFER_PROJECT_DECISION_INVALID');
  });

  it('lists the ignored identities so tasks and schedules can be skipped', () => {
    const resolved = validateProjectDecisions(candidates, [{ key: 'docs', action: 'ignore' }]);
    expect([...ignoredProjectKeys(resolved)].sort()).toEqual(['docs', 'tools']);
  });
});
