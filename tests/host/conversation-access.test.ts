import { describe, expect, it } from 'vitest';
import { authorizeStandaloneSend, authorizeTranscript, type ConversationAccessPorts } from '../../src/host/conversation-access.js';
import { MAX_HUB_SKILL_LINEAGE_DEPTH, type HubSkillHubFacts, type HubSkillLineageFacts, type HubSkillWorkspaceFacts } from '../../src/host/hub-skill-scope.js';

interface Fixture {
  readonly workspaces?: readonly HubSkillWorkspaceFacts[];
  readonly hubs?: readonly HubSkillHubFacts[];
  readonly lineage?: Readonly<Record<string, HubSkillLineageFacts>>;
  readonly unavailable?: readonly string[];
}

const cards: Readonly<Record<string, { readonly hubId: string; readonly taskId: string }>> = {
  'card-a': { hubId: 'hub-a', taskId: 'task-a' },
  'card-a-peer': { hubId: 'hub-a', taskId: 'task-a-peer' },
  'card-b': { hubId: 'hub-b', taskId: 'task-b' },
};

const tasks: Readonly<Record<string, string>> = {
  'task-a': 'hub-a',
  'task-a-peer': 'hub-a',
  'task-b': 'hub-b',
};

const defaultHubs: readonly HubSkillHubFacts[] = [
  { id: 'hub-a', projects: [] },
  { id: 'hub-b', projects: [] },
];

function access(fixture: Fixture = {}): ConversationAccessPorts {
  const lineage: Record<string, HubSkillLineageFacts> = {
    'card-a': {},
    'card-a-peer': {},
    'card-b': {},
    'card-a-delegate': { origin: 'subagent', parentSessionId: 'card-a' },
    standalone: {},
    'standalone-peer': {},
    'standalone-delegate': { origin: 'subagent', parentSessionId: 'standalone' },
    ...fixture.lineage,
  };
  return {
    bySession: id => cards[id],
    byTask: id => tasks[id] === undefined ? undefined : { hubId: tasks[id]! },
    lineage: async id => {
      if (fixture.unavailable?.includes(id) === true) throw new Error('history unavailable');
      return lineage[id];
    },
    workspaces: async () => fixture.workspaces ?? [],
    hubs: () => fixture.hubs ?? defaultHubs,
  };
}

function subagentChain(edges: number): Readonly<Record<string, HubSkillLineageFacts>> {
  const lineage: Record<string, HubSkillLineageFacts> = { root: {} };
  let parent = 'root';
  for (let index = 0; index < edges; index += 1) {
    const session = 'deep-' + index;
    lineage[session] = { origin: 'subagent', parentSessionId: parent };
    parent = session;
  }
  return lineage;
}

function workspaceIn(projectIds: readonly string[]): Fixture {
  return {
    workspaces: [{ id: 'workspace', sessionIds: ['standalone'] }],
    hubs: [
      { id: 'hub-a', projects: projectIds.includes('hub-a') ? [{ workspaceId: 'workspace' }] : [] },
      { id: 'hub-b', projects: projectIds.includes('hub-b') ? [{ workspaceId: 'workspace' }] : [] },
    ],
  };
}

describe('passive transcript authorization', () => {
  it('lets a standalone chat read cards of every Hub with its workspace in two Hubs, one Hub, or none', async () => {
    const scopes: Array<{ label: string; fixture: Fixture }> = [
      { label: 'no workspace', fixture: {} },
      { label: 'one Hub', fixture: workspaceIn(['hub-a']) },
      { label: 'two Hubs', fixture: workspaceIn(['hub-a', 'hub-b']) },
    ];
    for (const { label, fixture } of scopes) {
      const ports = access(fixture);
      await expect(authorizeTranscript(ports, 'standalone', 'card-a'), label).resolves.toEqual({ kind: 'card', hubId: 'hub-a', taskId: 'task-a' });
      await expect(authorizeTranscript(ports, 'standalone', 'card-b'), label).resolves.toEqual({ kind: 'card', hubId: 'hub-b', taskId: 'task-b' });
    }
  });

  it('lets a standalone chat and its delegated descendant read a root standalone conversation', async () => {
    const ports = access();
    await expect(authorizeTranscript(ports, 'standalone', 'standalone-peer')).resolves.toEqual({ kind: 'standalone' });
    await expect(authorizeTranscript(ports, 'standalone-delegate', 'standalone-peer')).resolves.toEqual({ kind: 'standalone' });
    await expect(authorizeTranscript(ports, 'standalone-delegate', 'card-b')).resolves.toEqual({ kind: 'card', hubId: 'hub-b', taskId: 'task-b' });
  });

  it('lets a card conversation and its delegated descendant read only a card of their own Hub', async () => {
    const ports = access();
    await expect(authorizeTranscript(ports, 'card-a', 'card-a-peer')).resolves.toEqual({ kind: 'card', hubId: 'hub-a', taskId: 'task-a-peer' });
    await expect(authorizeTranscript(ports, 'card-a-delegate', 'card-a-peer')).resolves.toEqual({ kind: 'card', hubId: 'hub-a', taskId: 'task-a-peer' });
  });

  it('refuses a card conversation reading another Hub and a standalone target', async () => {
    const ports = access();
    await expect(authorizeTranscript(ports, 'card-a', 'card-b')).resolves.toBeUndefined();
    await expect(authorizeTranscript(ports, 'card-a-delegate', 'card-b')).resolves.toBeUndefined();
    await expect(authorizeTranscript(ports, 'card-a', 'standalone-peer')).resolves.toBeUndefined();
    await expect(authorizeTranscript(ports, 'card-a-delegate', 'standalone-peer')).resolves.toBeUndefined();
  });

  it('lets a standalone chat read an unadopted fork target with a parent link and no subagent origin', async () => {
    const ports = access({ lineage: { 'card-fork': { parentSessionId: 'card-a' } } });
    await expect(authorizeTranscript(ports, 'standalone', 'card-fork')).resolves.toEqual({ kind: 'standalone' });
  });

  it('refuses a caller lineage beyond the traversal bound', async () => {
    const atBound = subagentChain(MAX_HUB_SKILL_LINEAGE_DEPTH);
    await expect(authorizeTranscript(access({ lineage: atBound }), 'deep-' + (MAX_HUB_SKILL_LINEAGE_DEPTH - 1), 'card-a'))
      .resolves.toEqual({ kind: 'card', hubId: 'hub-a', taskId: 'task-a' });
    const beyondBound = subagentChain(MAX_HUB_SKILL_LINEAGE_DEPTH + 1);
    await expect(authorizeTranscript(access({ lineage: beyondBound }), 'deep-' + MAX_HUB_SKILL_LINEAGE_DEPTH, 'card-a'))
      .resolves.toBeUndefined();
  });

  it('refuses an unknown or unverifiable caller', async () => {
    const ports = access({ unavailable: ['standalone'] });
    await expect(authorizeTranscript(ports, 'ghost-caller', 'card-a')).resolves.toBeUndefined();
    await expect(authorizeTranscript(ports, 'standalone', 'card-a')).resolves.toBeUndefined();
    const cyclic = access({ lineage: { cycle: { origin: 'subagent', parentSessionId: 'cycle' } } });
    await expect(authorizeTranscript(cyclic, 'cycle', 'card-a')).resolves.toBeUndefined();
  });

  it('refuses an unknown target and targets that are not user-facing conversations', async () => {
    const ports = access({ unavailable: ['unreadable-target'] });
    await expect(authorizeTranscript(ports, 'standalone', 'ghost-target')).resolves.toBeUndefined();
    await expect(authorizeTranscript(ports, 'standalone', 'unreadable-target')).resolves.toBeUndefined();
    await expect(authorizeTranscript(ports, 'standalone', 'card-a-delegate')).resolves.toBeUndefined();
    await expect(authorizeTranscript(ports, 'standalone', 'standalone-delegate')).resolves.toBeUndefined();
  });
});

describe('standalone send provenance', () => {
  it('accepts only the caller\'s own verified workspace membership', async () => {
    await expect(authorizeStandaloneSend(access(workspaceIn(['hub-a'])), 'standalone', 'task-a'))
      .resolves.toEqual({ hubId: 'hub-a', taskId: 'task-a' });
  });

  it('refuses a delegated lineage for a send while its transcript read is a standalone caller', async () => {
    // The caller itself is in no workspace; only its parent chat is. Borrowing that
    // membership would allow an effectful standalone send from delegated work, while
    // the passive read classifies the same lineage by its verified chain.
    const ports = access();
    await expect(authorizeStandaloneSend(ports, 'standalone-delegate', 'task-a')).resolves.toBeUndefined();
    await expect(authorizeTranscript(ports, 'standalone-delegate', 'standalone-peer')).resolves.toEqual({ kind: 'standalone' });
  });

  it('refuses a standalone send when two Hubs share the caller\'s workspace', async () => {
    await expect(authorizeStandaloneSend(access(workspaceIn(['hub-a', 'hub-b'])), 'standalone', 'task-a')).resolves.toBeUndefined();
  });

  it('refuses a card conversation and a verified descendant of one', async () => {
    const ports = access();
    await expect(authorizeStandaloneSend(ports, 'card-a', 'task-a')).resolves.toBeUndefined();
    // A descendant proves card lineage, not standalone provenance, so the pre-existing
    // task-descendant refusal is preserved instead of widened.
    await expect(authorizeStandaloneSend(ports, 'card-a-delegate', 'task-a')).resolves.toBeUndefined();
  });

  it('refuses attached delegates and ambiguous native workspace membership', async () => {
    const attached = access({
      workspaces: [{ id: 'workspace', sessionIds: ['standalone', 'card-a-delegate', 'standalone-delegate', 'unknown'] }],
      hubs: workspaceIn(['hub-a']).hubs,
    });
    for (const id of ['card-a-delegate', 'standalone-delegate', 'unknown']) {
      await expect(authorizeStandaloneSend(attached, id, 'task-a')).resolves.toBeUndefined();
    }
    const ambiguous = access({
      workspaces: [
        { id: 'workspace', sessionIds: ['standalone'] },
        { id: 'unlinked', sessionIds: ['standalone'] },
      ],
      hubs: workspaceIn(['hub-a']).hubs,
    });
    await expect(authorizeStandaloneSend(ambiguous, 'standalone', 'task-a')).resolves.toBeUndefined();
  });

  it('refuses an unknown caller, an unknown target, and another Hub', async () => {
    const ports = access(workspaceIn(['hub-a']));
    await expect(authorizeStandaloneSend(ports, 'unknown', 'task-a')).resolves.toBeUndefined();
    await expect(authorizeStandaloneSend(ports, 'standalone', 'missing-task')).resolves.toBeUndefined();
    await expect(authorizeStandaloneSend(ports, 'standalone', 'task-b')).resolves.toBeUndefined();
  });
});
