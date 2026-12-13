import { describe, expect, it } from 'vitest';
import { authorizeStandaloneSend, authorizeTranscript, type ConversationAccessPorts } from '../../src/host/conversation-access.js';

const ports: ConversationAccessPorts = {
  bySession: id => id === 'card-session' ? { hubId: 'hub', taskId: 'card-task' } : undefined,
  byTask: id => id === 'target-task' ? { hubId: 'hub' } : id === 'other-hub-task' ? { hubId: 'other' } : undefined,
  lineage: async id => id === 'card-session' ? {} : id === 'descendant' ? { origin: 'subagent', parentSessionId: 'card-session' } : id === 'standalone' ? {} : id === 'delegated' ? { origin: 'subagent', parentSessionId: 'standalone' } : undefined,
  workspaces: async () => [{ id: 'workspace', sessionIds: ['standalone'] }],
  hubs: () => [{ id: 'hub', projects: [{ workspaceId: 'workspace' }] }, { id: 'other', projects: [] }],
};

describe('standalone send provenance', () => {
  it('accepts only the caller\'s own verified workspace membership', async () => {
    await expect(authorizeStandaloneSend(ports, 'standalone', 'target-task')).resolves.toEqual({ hubId: 'hub', taskId: 'target-task' });
  });

  it('refuses a delegated lineage even when its ancestor owns a workspace', async () => {
    // The caller itself is in no workspace; only its parent chat is. Borrowing that
    // membership would allow an effectful standalone send from delegated work.
    await expect(authorizeStandaloneSend(ports, 'delegated', 'target-task')).resolves.toBeUndefined();
    await expect(authorizeTranscript(ports, 'delegated', 'standalone')).resolves.toBeUndefined();
  });

  it('refuses a card conversation and a verified descendant of one', async () => {
    await expect(authorizeStandaloneSend(ports, 'card-session', 'target-task')).resolves.toBeUndefined();
    // A descendant proves card lineage, not standalone provenance, so the pre-existing
    // task-descendant refusal is preserved instead of widened.
    await expect(authorizeStandaloneSend(ports, 'descendant', 'target-task')).resolves.toBeUndefined();
  });

  it('refuses attached delegates and ambiguous native workspace membership', async () => {
    const attached: ConversationAccessPorts = {
      ...ports,
      workspaces: async () => [{ id: 'workspace', sessionIds: ['standalone', 'descendant', 'delegated', 'unknown'] }],
    };
    for (const id of ['descendant', 'delegated', 'unknown']) {
      await expect(authorizeStandaloneSend(attached, id, 'target-task')).resolves.toBeUndefined();
    }
    await expect(authorizeStandaloneSend({
      ...attached,
      workspaces: async () => [...await attached.workspaces(), { id: 'unlinked', sessionIds: ['standalone'] }],
    }, 'standalone', 'target-task')).resolves.toBeUndefined();
  });

  it('refuses an unknown caller, an unknown target, and another Hub', async () => {
    await expect(authorizeStandaloneSend(ports, 'unknown', 'target-task')).resolves.toBeUndefined();
    await expect(authorizeStandaloneSend(ports, 'standalone', 'missing-task')).resolves.toBeUndefined();
    await expect(authorizeStandaloneSend(ports, 'standalone', 'other-hub-task')).resolves.toBeUndefined();
  });

  it('still admits a card conversation reading a card in its own Hub', async () => {
    await expect(authorizeTranscript(ports, 'card-session', 'standalone')).resolves.toBeUndefined();
    await expect(authorizeTranscript(ports, 'descendant', 'standalone')).resolves.toBeUndefined();
  });
});
