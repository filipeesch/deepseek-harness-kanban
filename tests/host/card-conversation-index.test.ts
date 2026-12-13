import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { productToolDefinitions } from '../../src/host/tools.js';
import { fixture } from './helpers.js';

const fixtures: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const f of fixtures.splice(0)) await f.close(); });

const exec = () => ({ signal: new AbortController().signal, agent: { id: 'ordinary-session' }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext);

function named(definitions: ToolDefinition[], name: string): ToolDefinition {
  const definition = definitions.find(value => value.name === name);
  if (definition === undefined) throw new Error('Missing tool ' + name);
  return definition;
}

interface IndexedCard {
  sessionIds: string[];
  closedSessionIds: string[];
  conversations: Array<{ sessionId: string; open: boolean; agent?: string; role: string; currentStageOwner: boolean }>;
}

/** A fixture whose history reader is observable, so a card read can be proved not to fetch bodies. */
async function setup() {
  const history = vi.fn(async (_sessionId: string) => []);
  const f = await fixture({ history });
  fixtures.push(f);
  const tools = productToolDefinitions(f.app);
  return { ...f, history, run: (name: string, args: Record<string, unknown>) => named(tools, name).execute(args, exec()) };
}

describe('get_card conversation index', () => {
  it('lists the main, side, agent, and closed conversations by session ID without reading histories', async () => {
    const f = await setup();
    const task = await f.store.createTask({ projectId: f.project.id, title: 'Indexed card', description: 'Body' });
    await f.store.addSession(task.id, 'main-session');
    await f.store.addSession(task.id, 'side-session');
    await f.store.addSession(task.id, 'agent-session', undefined, 'reviewer');
    await f.store.addSession(task.id, 'closed-session');
    await f.store.closeSession(task.id, 'closed-session');

    const card = await f.run('get_card', { task_id: task.id }) as IndexedCard;

    // The legacy fields stay available beside the index.
    expect(card.sessionIds).toEqual(['main-session', 'side-session', 'agent-session', 'closed-session']);
    expect(card.closedSessionIds).toEqual(['closed-session']);
    expect(card.conversations).toEqual([
      { sessionId: 'main-session', open: true, role: 'main', currentStageOwner: true },
      { sessionId: 'side-session', open: true, role: 'side', currentStageOwner: false },
      { sessionId: 'agent-session', open: true, agent: 'reviewer', role: 'agent', currentStageOwner: false },
      { sessionId: 'closed-session', open: false, role: 'side', currentStageOwner: false },
    ]);
    expect(f.history).not.toHaveBeenCalled();
  });

  it('names the tool description promise that a card read never fetches message bodies', async () => {
    const f = await setup();
    const description = named(productToolDefinitions(f.app), 'get_card').description;
    expect(description).toContain('read_conversation');
    expect(description).toContain('never fetches message bodies');
    expect(description).toContain('session ID');
  });
});
