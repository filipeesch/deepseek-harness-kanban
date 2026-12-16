import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HubStateSchema } from '../../src/domain/hub-schema.js';
import { BoundedCache } from '../../src/domain/bounded-cache.js';
import { clearWorkflowParseFacts, workflowParseFacts, restoreLegacyStageDescriptions, canonicalWorkflow } from '../../src/domain/schema-parts.js';
import { DEFAULT_WORKFLOW_YAML } from '../../src/domain/workflow.js';
import { sampleHub } from './hub-helpers.js';

// Count every real parse; the counter never reads the clock, so a loaded machine cannot change a verdict.
const parses = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../src/domain/workflow.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../src/domain/workflow.js')>();
  return { ...real, parseWorkflow: (yaml: string) => { parses.count += 1; return real.parseWorkflow(yaml); } };
});

const real = async () => (await vi.importActual<typeof import('../../src/domain/workflow.js')>('../../src/domain/workflow.js'));
const FLOW = ['name: Flow', 'initial_column: a', 'columns:', '  - id: a', '    label: A', '    description: Authored description', '  - id: b', '    label: B', ''].join('\n');
const OTHER = ['name: Other', 'initial_column: a', 'columns:', '  - id: a', '    label: A', ''].join('\n');
const INVALID = ['name: Broken', 'columns: []', ''].join('\n');

async function hubWith(texts: string[]) {
  const { parseWorkflow } = await real();
  const hub = sampleHub();
  const base = hub.boards[0]!;
  hub.boards = texts.map((text, index) => ({ ...base, id: 'board-' + index, name: 'Board ' + index, workflowYaml: text, workflow: parseWorkflow(text) }));
  return hub;
}

beforeEach(() => { clearWorkflowParseFacts(); parses.count = 0; });

describe('workflow parse facts', () => {
  it('equals a fresh parse for valid and invalid documents', async () => {
    const { parseWorkflow } = await real();
    for (const text of [DEFAULT_WORKFLOW_YAML, FLOW, OTHER]) {
      const facts = workflowParseFacts(text);
      const fresh = parseWorkflow(text);
      expect(facts.ok).toBe(true);
      if (facts.ok) {
        expect(facts.canonical).toBe(canonicalWorkflow(fresh));
        expect([...facts.descriptions]).toEqual(fresh.columns.map(column => [column.id, column.description]));
      }
    }
    let message = '';
    try { parseWorkflow(INVALID); } catch (error) { message = (error as Error).message; }
    expect(message).not.toBe('');
    expect(workflowParseFacts(INVALID)).toEqual({ ok: false, message });
  });

  it('parses each distinct text once across repeated Hub parses', async () => {
    const hub = await hubWith([FLOW, OTHER, FLOW]);
    HubStateSchema.parse(hub);
    const first = parses.count;
    HubStateSchema.parse(structuredClone(hub));
    HubStateSchema.parse(structuredClone(hub));
    expect(first).toBe(2);
    expect(parses.count).toBe(first);
  });

  it('reports the same error every time for an invalid document', async () => {
    const hub = await hubWith([FLOW]);
    hub.boards[0]!.workflowYaml = INVALID;
    const messages = [1, 2].map(() => { try { HubStateSchema.parse(hub); return 'parsed'; } catch (error) { return (error as Error).message; } });
    expect(messages[0]).not.toBe('parsed');
    expect(messages[1]).toBe(messages[0]);
    expect(parses.count).toBe(1);
  });

  it('parses a changed text again and does not use the previous result', async () => {
    const hub = await hubWith([FLOW]);
    HubStateSchema.parse(hub);
    const edited = await hubWith([OTHER]);
    HubStateSchema.parse(edited);
    expect(parses.count).toBe(2);
    const changed = structuredClone(hub);
    changed.boards[0]!.workflowYaml = OTHER;
    expect(() => HubStateSchema.parse(changed)).toThrow();
  });

  it('keeps authored descriptions restored from the remembered facts', async () => {
    const { parseWorkflow } = await real();
    const stripped = parseWorkflow(FLOW);
    delete stripped.columns[0]!.description;
    const restored = restoreLegacyStageDescriptions(stripped, FLOW);
    expect(restored.columns[0]!.description).toBe('Authored description');
    expect(restoreLegacyStageDescriptions(stripped, FLOW).columns[0]!.description).toBe('Authored description');
    expect(parses.count).toBe(1);
  });

  it('hands every Hub parse its own workflow object', async () => {
    // The remembered value holds strings only; the parsed workflow each caller receives is its own.
    const hub = await hubWith([FLOW]);
    const parsed = HubStateSchema.parse(hub);
    parsed.boards[0]!.workflow.columns[0]!.name = 'Mutated';
    const again = HubStateSchema.parse(hub);
    expect(again.boards[0]!.workflow.columns[0]!.name).toBe('A');
  });
});

describe('bounded cache', () => {
  it('holds no more than its entry bound and evicts the least recently used', () => {
    const cache = new BoundedCache<string, number>(3, 1_000);
    for (const key of ['a', 'b', 'c']) cache.set(key, 1, 1);
    cache.get('a');
    cache.set('d', 1, 1);
    expect(cache.size).toBe(3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
  });

  it('holds no more than its weight bound and skips a value heavier than the bound', () => {
    const cache = new BoundedCache<string, number>(100, 10);
    cache.set('a', 1, 6);
    cache.set('b', 2, 6);
    expect(cache.size).toBe(1);
    expect(cache.weight).toBe(6);
    cache.set('huge', 3, 11);
    expect(cache.get('huge')).toBeUndefined();
    expect(cache.weight).toBe(6);
  });

  it('keeps parsing correctly when more texts than the bound are used', async () => {
    const { parseWorkflow } = await real();
    for (let index = 0; index < 200; index += 1) {
      const text = ['name: W' + index, 'initial_column: a', 'columns:', '  - id: a', '    label: A', ''].join('\n');
      const facts = workflowParseFacts(text);
      expect(facts.ok && facts.canonical === canonicalWorkflow(parseWorkflow(text))).toBe(true);
    }
  });
});
