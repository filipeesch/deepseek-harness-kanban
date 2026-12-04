import { describe, expect, it } from 'vitest';
import {
  MAX_HUB_SKILL_LINEAGE_DEPTH,
  resolveHubSkillScope,
  type HubSkillHubFacts,
  type HubSkillLineageFacts,
  type HubSkillScopePorts,
  type HubSkillWorkspaceFacts,
} from '../../src/host/hub-skill-scope.js';

interface Fixture {
  cards?: Record<string, string>;
  lineage?: Record<string, HubSkillLineageFacts>;
  workspaces?: HubSkillWorkspaceFacts[];
  hubs?: HubSkillHubFacts[];
  failLineage?: boolean;
  failWorkspaces?: boolean;
}

function ports(fixture: Fixture): HubSkillScopePorts {
  return {
    locator: { bySession: id => fixture.cards?.[id] === undefined ? undefined : { hubId: fixture.cards[id]! } },
    lineage: async id => {
      if (fixture.failLineage === true) throw new Error('history unavailable');
      return fixture.lineage?.[id];
    },
    workspaces: async () => {
      if (fixture.failWorkspaces === true) throw new Error('workspace registry unavailable');
      return fixture.workspaces ?? [];
    },
    hubs: () => fixture.hubs ?? [],
  };
}

describe('Hub skill scope', () => {
  it('resolves a card conversation to its own Hub', async () => {
    const resolved = await resolveHubSkillScope(ports({ cards: { 'session-1': 'hub-a' } }), 'session-1');
    expect(resolved).toEqual({ hubId: 'hub-a', via: 'card' });
  });

  it('inherits the Hub of a delegated ancestor through subagent edges', async () => {
    const context = ports({
      cards: { 'root-session': 'hub-a' },
      lineage: { child: { parentSessionId: 'root-session', origin: 'subagent' } },
      hubs: [{ id: 'hub-b', projects: [] }],
    });
    expect(await resolveHubSkillScope(context, 'child')).toEqual({ hubId: 'hub-a', via: 'lineage' });
  });

  it('follows a multi-level delegation chain', async () => {
    const context = ports({
      cards: { root: 'hub-a' },
      lineage: {
        middle: { parentSessionId: 'root', origin: 'subagent' },
        leaf: { parentSessionId: 'middle', origin: 'subagent' },
      },
    });
    expect(await resolveHubSkillScope(context, 'leaf')).toEqual({ hubId: 'hub-a', via: 'lineage' });
  });

  it('never inherits a Hub through a fork edge', async () => {
    const context = ports({
      cards: { root: 'hub-a' },
      lineage: { fork: { parentSessionId: 'root' } },
    });
    expect(await resolveHubSkillScope(context, 'fork')).toBeUndefined();
  });

  it('stops at an unknown parent instead of assuming ownership', async () => {
    const context = ports({
      cards: { root: 'hub-a' },
      lineage: { child: { parentSessionId: 'missing', origin: 'subagent' } },
    });
    expect(await resolveHubSkillScope(context, 'child')).toBeUndefined();
  });

  it('bounds a cyclic or endless delegation chain', async () => {
    const lineage: Record<string, HubSkillLineageFacts> = {};
    for (let index = 0; index < MAX_HUB_SKILL_LINEAGE_DEPTH * 2; index += 1) {
      lineage['session-' + index] = { parentSessionId: 'session-' + (index + 1), origin: 'subagent' };
    }
    const context = ports({ lineage });
    expect(await resolveHubSkillScope(context, 'session-0')).toBeUndefined();
  });

  it('stops a cycle instead of looping forever', async () => {
    const context = ports({
      lineage: {
        a: { parentSessionId: 'b', origin: 'subagent' },
        b: { parentSessionId: 'a', origin: 'subagent' },
      },
    });
    expect(await resolveHubSkillScope(context, 'a')).toBeUndefined();
  });

  it('accepts an ordinary chat whose workspace belongs to exactly one Hub', async () => {
    const context = ports({
      lineage: { 'chat-1': {} },
      workspaces: [{ id: 'workspace-1', sessionIds: ['chat-1'] }],
      hubs: [
        { id: 'hub-a', projects: [{ workspaceId: 'workspace-1' }, { workspaceId: 'workspace-1' }] },
        { id: 'hub-b', projects: [{ workspaceId: 'workspace-2' }] },
      ],
    });
    expect(await resolveHubSkillScope(context, 'chat-1')).toEqual({ hubId: 'hub-a', via: 'workspace' });
  });

  it('accepts several linked projects that all belong to one Hub', async () => {
    const context = ports({
      lineage: { 'chat-1': {} },
      workspaces: [{ id: 'workspace-1', sessionIds: ['chat-1'] }],
      hubs: [
        { id: 'hub-a', projects: [{ workspaceId: 'workspace-1' }, { workspaceId: 'workspace-1' }, { workspaceId: 'workspace-3' }] },
        { id: 'hub-b', projects: [{ workspaceId: 'workspace-2' }] },
      ],
    });
    expect(await resolveHubSkillScope(context, 'chat-1')).toEqual({ hubId: 'hub-a', via: 'workspace' });
  });

  it('fails closed when the workspace registry cannot be read', async () => {
    const context = ports({ lineage: { 'chat-1': {} }, failWorkspaces: true });
    expect(await resolveHubSkillScope(context, 'chat-1')).toBeUndefined();
  });

  it('requires no Hub when a known workspace membership has unverifiable lineage', async () => {
    const context = ports({
      failLineage: true,
      workspaces: [{ id: 'workspace-1', sessionIds: ['chat-1'] }],
      hubs: [{ id: 'hub-a', projects: [{ workspaceId: 'workspace-1' }] }],
    });
    expect(await resolveHubSkillScope(context, 'chat-1')).toBeUndefined();
  });

  it('requires no Hub for a delegate whose parent cannot be read', async () => {
    const context = ports({
      lineage: { child: { parentSessionId: 'missing', origin: 'subagent', }, },
      workspaces: [{ id: 'workspace-1', sessionIds: ['child', 'missing'] }],
      hubs: [{ id: 'hub-a', projects: [{ workspaceId: 'workspace-1' }] }],
    });
    expect(await resolveHubSkillScope(context, 'child')).toBeUndefined();
  });

  it('uses the verified ordinary root workspace for a delegate of an ordinary chat', async () => {
    const context = ports({
      lineage: {
        child: { parentSessionId: 'chat-1', origin: 'subagent' },
        'chat-1': {},
      },
      workspaces: [{ id: 'workspace-1', sessionIds: ['chat-1'] }],
      hubs: [{ id: 'hub-a', projects: [{ workspaceId: 'workspace-1' }] }],
    });
    expect(await resolveHubSkillScope(context, 'child')).toEqual({ hubId: 'hub-a', via: 'workspace' });
  });

  it('keeps the card Hub for a verified delegate even when a workspace maps elsewhere', async () => {
    const context = ports({
      cards: { 'card-session': 'hub-a' },
      lineage: { child: { parentSessionId: 'card-session', origin: 'subagent' } },
      workspaces: [{ id: 'workspace-1', sessionIds: ['child'] }],
      hubs: [{ id: 'hub-b', projects: [{ workspaceId: 'workspace-1' }] }],
    });
    expect(await resolveHubSkillScope(context, 'child')).toEqual({ hubId: 'hub-a', via: 'lineage' });
  });

  it('refuses two Hubs that share the same workspace', async () => {
    const context = ports({
      lineage: { 'chat-1': {} },
      workspaces: [{ id: 'shared', sessionIds: ['chat-1'] }],
      hubs: [
        { id: 'hub-a', projects: [{ workspaceId: 'shared' }] },
        { id: 'hub-b', projects: [{ workspaceId: 'shared' }] },
      ],
    });
    expect(await resolveHubSkillScope(context, 'chat-1')).toBeUndefined();
  });

  it('refuses an ordinary chat with no linked workspace', async () => {
    const context = ports({
      workspaces: [{ id: 'workspace-1', sessionIds: ['another-chat'] }],
      hubs: [{ id: 'hub-a', projects: [{ workspaceId: 'workspace-1' }] }],
    });
    expect(await resolveHubSkillScope(context, 'chat-1')).toBeUndefined();
  });

  it('refuses a workspace no registered project claims', async () => {
    const context = ports({
      lineage: { 'chat-1': {} },
      workspaces: [{ id: 'workspace-9', sessionIds: ['chat-1'] }],
      hubs: [{ id: 'hub-a', projects: [{ workspaceId: 'workspace-1' }, {}] }],
    });
    expect(await resolveHubSkillScope(context, 'chat-1')).toBeUndefined();
  });

  it('is never inferred from a working directory or a default Hub', async () => {
    const context = ports({ hubs: [{ id: 'hub-a', projects: [] }] });
    expect(await resolveHubSkillScope(context, 'chat-1')).toBeUndefined();
  });
});