import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseDocument } from 'yaml';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { defaultDestination } from '../../src/domain/transitions.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import { PRODUCT_TOOL_NAMES } from '../../src/host/tools/names.js';
import { COORDINATION_PLAN_TOOLS, productToolDefinitions, WORKFLOW_DESIGN_TOOLS } from '../../src/host/tools.js';
import { DESCRIPTION_CEILING } from '../../src/domain/workflow-warnings.js';
import { AGENT_TRANSITION_REASON_LIMIT } from '../../src/domain/transition-reason.js';
import { fixture, taskWithConversation } from './helpers.js';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const skillRoot = path.join(root, 'presets/skills');
interface Expression { __jsExpr: string }
interface Entry {
  id: string;
  name: string;
  group?: boolean;
  disabled?: Expression;
  isolate?: Record<string, boolean>;
  config?: Record<string, unknown>;
}
interface Patch { insert: Entry[] }

interface PresetRow {
  readonly rowId: string;
  readonly id: string;
  readonly name: string;
  readonly order: number;
  readonly skill: string;
}

const PRESETS: readonly PresetRow[] = [
  { rowId: 'preset-kanban-workflow-architect', id: 'kanban-workflow-architect', name: 'Kanban Workflow Architect', order: 20, skill: 'kanban-workflow-design' },
  { rowId: 'preset-kanban-project-planner', id: 'kanban-project-planner', name: 'Kanban Project Planner', order: 21, skill: 'kanban-project-planning' },
  { rowId: 'preset-kanban-project-manager', id: 'kanban-project-manager', name: 'Kanban Project Manager', order: 22, skill: 'kanban-project-orchestration' },
  { rowId: 'preset-kanban-workflow-operator', id: 'kanban-workflow-operator', name: 'Kanban Workflow Operator', order: 23, skill: 'kanban-workflow-operation' },
];

// Preserve Loader expressions rather than quietly treating !!js as plain text.
// The real-composition lane also exercises the actual Host Loader and schemas.
function readPatch(text: string): Patch[] {
  const document = parseDocument(text, { customTags: [{
    tag: 'tag:yaml.org,2002:js',
    resolve: (source: string) => ({ __jsExpr: source }),
  }] });
  expect(document.errors).toEqual([]);
  expect(document.warnings).toEqual([]);
  return document.toJS() as Patch[];
}

async function composition() {
  const patch = readPatch(await readFile(path.join(root, 'cordis.patch.yml'), 'utf8'));
  const rows = patch.flatMap(layer => layer.insert);
  const presets = PRESETS.map(definition => {
    const row = rows.find(candidate => candidate.id === definition.rowId);
    expect(row, definition.rowId).toBeDefined();
    return { definition, row: row!, plugins: (row!.config!.plugins ?? []) as Entry[] };
  });
  return { rows, presets };
}

function evaluate(expression: Expression, baseUrl: string, platform = process.platform) {
  const context = { get: () => undefined };
  // Only evaluates the repository-owned patch, not user-supplied input.
  return new Function('process', 'baseUrl', 'ctx', `return (${expression.__jsExpr});`)(
    { platform, getBuiltinModule: process.getBuiltinModule }, baseUrl, context,
  );
}

async function markdownFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(entry => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? markdownFiles(target) : entry.name.endsWith('.md') ? [target] : [];
  }));
  return files.flat();
}

const temporaryRoots: Array<{ directory: string; canonical: string }> = [];
afterEach(async () => {
  for (const { directory, canonical } of temporaryRoots.splice(0)) {
    // Verify the exact owned temporary target before recursive cleanup.
    expect(path.basename(directory)).toMatch(/^dsh-kanban-preset-/);
    expect(await realpath(directory)).toBe(canonical);
    await rm(directory, { recursive: true });
  }
});

function allowed(preset: { plugins: Entry[] }): string[] {
  const row = preset.plugins.find(plugin => plugin.id === 'preset-tools');
  expect(row, 'preset-tools').toBeDefined();
  return row!.config!.allow as string[];
}

function plugin(preset: { plugins: Entry[] }, id: string): Entry | undefined {
  return preset.plugins.find(entry => entry.id === id);
}

describe('shipped agent presets', () => {
  it('declares one independent preset per role without remounting the host', async () => {
    const { rows, presets } = await composition();
    expect(rows.filter(row => row.name === 'dsh-kanban')).toHaveLength(1);
    const declared = rows.filter(row => row.name === '@deepseek-ai/dsh-agent-preset');
    expect(declared.map(row => row.id)).toEqual(PRESETS.map(definition => definition.rowId));
    for (const { definition, row, plugins } of presets) {
      expect(row.config).toMatchObject({ id: definition.id, name: definition.name, order: definition.order });
      expect(typeof row.config!.description).toBe('string');
      expect(new Set(plugins.map(entry => entry.id)).size).toBe(plugins.length);
      expect(plugins.some(entry => entry.name === 'dsh-kanban')).toBe(false);
      const persona = plugin({ plugins }, 'persona')!;
      const prefix = persona.config!.prefix as string;
      expect(prefix.length, definition.id).toBeLessThan(4000);
      expect(prefix).toContain(definition.skill);
      expect(persona.config!.complete).not.toBe(true);
      expect(plugin({ plugins }, 'kanban-skills')!.config).toMatchObject({ providerName: 'kanban-bundled', includeDefaultRoots: false });
      expect(plugin({ plugins }, 'tool-skill')).toBeDefined();
      // The two project roles declare a tool boundary; the architect keeps the gate it ships.
      expect(plugin({ plugins }, 'preset-tools') === undefined, definition.id).toBe(['kanban-workflow-architect', 'kanban-workflow-operator'].includes(definition.id));
      // A question to the person goes through decision_request in both project roles.
      expect(plugin({ plugins }, 'tool-ask-user') === undefined, definition.id).toBe(!['kanban-workflow-architect', 'kanban-workflow-operator'].includes(definition.id));
    }
  });

  it('preserves the complete pinned PTC plugin composition without remounting the host', async () => {
    // Fixture: dsh-v0.2.2-rc.1, commit 66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db,
    // packages/bundle/web-app/presets/ptc.patch.yml. Update intentionally when the host pin changes.
    const pinned = readPatch(await readFile(path.join(root, 'tests/fixtures/pinned-ptc-preset.yml'), 'utf8'));
    const original = pinned[0]!.insert[0]!.config!.plugins as Entry[];
    const { presets } = await composition();
    const operator = presets[3]!;
    const entries = operator.plugins.filter(entry => entry.id !== 'kanban-skills');
    expect(entries.map(entry => entry.id)).toEqual(original.map(entry => entry.id));
    for (let i = 0; i < entries.length; i++) {
      if (entries[i]!.id === 'persona') {
        expect(entries[i]!.name).toBe(original[i]!.name);
        continue;
      }
      expect(entries[i], entries[i]!.id).toEqual(original[i]);
    }
    expect(plugin(operator, 'tool-executor-ptc')?.name).toBe('@deepseek-ai/dsh-tool-executor-ptc');
    expect(plugin(operator, 'preset-tools')).toBeUndefined();
    expect(plugin(operator, 'planning')).toBeDefined();
  });

  it('asks for self-contained question pages in the operator guidance', async () => {
    const patch = await readFile(path.join(root, 'cordis.patch.yml'), 'utf8');
    expect(patch).toContain('Ask each question as a self-contained page');
    expect(patch).toContain('never announce, preview, or summarize the pages that follow');
    expect(patch).toContain('the form already shows the round');
    expect(patch).toContain('Never ask again what the conversation already settled');
  });

  it('keeps workflow operation and authoring guidance within their roles', async () => {
    const operator = await readFile(path.join(skillRoot, 'kanban-workflow-operation/SKILL.md'), 'utf8');
    for (const phrase of [
      'current stage', 'scripted stage', 'without a script or instruction', 'list_allowed_transitions', 'current stage instruction', 'user directly requests', 'automatic mode', 'explicit direct user request', 'not proof of user intent',
      'Stage orientation (facts from the active workflow):', 'Stage notice:', 'get_workflow_summary', 'set_next_transition', 'every stage is a valid place', 'forced jump', 'exception flag',
      'at most ' + AGENT_TRANSITION_REASON_LIMIT + ' characters',
    ]) {
      expect(operator).toContain(phrase);
    }
    const architect = await readFile(path.join(skillRoot, 'kanban-workflow-design/SKILL.md'), 'utf8');
    expect(architect).toContain('at most ' + DESCRIPTION_CEILING + ' characters');
    expect(architect).not.toContain('150 characters');
    expect(architect).toContain('not other authors');
    expect(architect).toContain('(references/stage-contracts.md)');
  });

  it('states the operator standing rule in its persona and keeps both operator texts generic', async () => {
    const { presets } = await composition();
    const persona = plugin(presets[3]!, 'persona')!.config!.prefix as string;
    expect(persona).toContain('kanban-workflow-operation');
    expect(persona).toContain('The current stage is your scope');
    expect(persona).toContain('Do not perform in the current stage work that another stage owns');
    expect(persona).toContain('When no stage owns the work, do it in the current stage');
    expect(persona).toContain("A stage's own instruction takes precedence");
    expect(persona).toContain('latest stage orientation or stage notice');
    expect(persona).toContain('get_workflow_summary');
    const skill = await readFile(path.join(skillRoot, 'kanban-workflow-operation/SKILL.md'), 'utf8');
    for (const text of [persona, skill]) expect(text).not.toMatch(/\b(deploy|merge|pull request|openspec|migration)s?\b/i);
  });

  it('ships the stage-contract reference the design skill links', async () => {
    const reference = await readFile(path.join(skillRoot, 'kanban-workflow-design/references/stage-contracts.md'), 'utf8');
    expect(reference.length).toBeLessThan(7000);
    for (const phrase of ['Description (at most ' + DESCRIPTION_CEILING + ' characters)', 'Transition ', 'Entry instruction', 'at most ' + AGENT_TRANSITION_REASON_LIMIT + ' characters', 'operator\'s standing rule', 'exactly one owning stage']) {
      expect(reference).toContain(phrase);
    }
    expect(reference).not.toMatch(/\b(deploy|merge|pull request|openspec|migration)s?\b/i);
  });

  it('teaches the architect to review a coupled change and to report configuration apart from execution', async () => {
    const { presets } = await composition();
    const persona = plugin(presets[0]!, 'persona')!.config!.prefix as string;
    for (const phrase of [
      'not approval to write',
      'review the candidate',
      'what you inspected, validated, or exercised',
      'engine-enforced rules, card configuration, and agent instructions',
      'not proof that a stage runs',
    ]) expect(persona, phrase).toContain(phrase);

    const skill = await readFile(path.join(skillRoot, 'kanban-workflow-design/SKILL.md'), 'utf8');
    for (const phrase of [
      'preview_workflow_batch', 'apply_workflow_batch', '(references/batch-authoring.md)',
      'discovery, never approval to write', 'review the exact candidate, diff, validation, and identifiable impacts against the approved routes',
      'what you inspected, validated, or exercised',
      'a validation pass or a measurement never proves',
    ]) expect(skill, phrase).toContain(phrase);

    const reference = await readFile(path.join(skillRoot, 'kanban-workflow-design/references/batch-authoring.md'), 'utf8');
    expect(reference.length).toBeLessThan(7000);
    for (const phrase of [
      'route-stale', 'admitted-advance', 'Engine-enforced', 'Card configuration', 'Agent instructions',
      'A preview handle is not approval', 'verified: true', 'Publishing stays a separate manual action',
      'stale preview', 'Never widen a preset',
    ]) expect(reference, phrase).toContain(phrase);

    // The batch tools stay behind the architect gate; a role mask never grows to hold them.
    for (const name of ['preview_workflow_batch', 'apply_workflow_batch']) {
      expect(WORKFLOW_DESIGN_TOOLS).toContain(name);
      for (const preset of [presets[1]!, presets[2]!]) expect(allowed(preset), name).not.toContain(name);
    }
  });

  it('keeps the architect able to inspect and validate a workflow', async () => {
    const { presets } = await composition();
    const architect = presets[0]!;
    const names = architect.plugins.map(entry => entry.name);
    for (const name of [
      'agent-instructions', 'time-context', 'tool-bash', 'tool-pwsh', 'tool-fs',
      'tool-fs-search', 'tool-jobs', 'tool-schedule', 'skill-filesystem', 'tool-skill',
      'tool-cordis', 'tool-goal', 'tool-ask-user', 'tool-todo', 'tool-web', 'tool-present',
    ]) expect(names).toContain('@deepseek-ai/dsh-' + name);
    const compaction = plugin(architect, 'compaction')!;
    expect(compaction.group).toBe(true);
    expect(compaction.isolate).toEqual({ compaction: true, toolResultPruner: true });
    const delegation = plugin(architect, 'delegation')!;
    expect(delegation.group).toBe(true);
    expect(delegation.isolate).toEqual({ workflowEngine: true });
    expect((delegation.config as unknown as Entry[]).map(entry => entry.name)).toContain('@deepseek-ai/dsh-tool-subagent');
  });

  it('gives the planner repository reads and shell but no way to write a file', async () => {
    const { presets } = await composition();
    const planner = presets[1]!;
    const names = planner.plugins.map(entry => entry.name);
    expect(names).toContain('@deepseek-ai/dsh-tool-bash');
    expect(names).toContain('@deepseek-ai/dsh-tool-fs');
    expect(names).toContain('@deepseek-ai/dsh-tool-fs-search');
    expect(names).toContain('@deepseek-ai/dsh-tool-web');
    expect(names).toContain('@deepseek-ai/dsh-tool-subagent');
    expect(plugin(planner, 'tool-subagent-fork')!.config).toMatchObject({ provider: 'fork', toolName: 'subagent_fork' });
    // The planner mounts no job tools, so a command must not become a job it cannot read.
    for (const id of ['tool-bash', 'tool-pwsh']) {
      expect(plugin(planner, id)!.config).toMatchObject({ enableRunInBackground: false, promoteOnTimeout: false });
    }
    const fileTools = plugin(planner, 'tool-fs')!;
    expect(fileTools.config).toMatchObject({ write: false, edit: false });
    const gate = plugin(planner, 'preset-tools')!;
    expect(gate.config).toMatchObject({ denyMcp: false });
  });

  it('gives the planner the plan tools without a general file write', async () => {
    const { presets } = await composition();
    const planner = presets[1]!;
    const entries = allowed(planner);
    for (const name of ['write_plan', 'patch_plan', ...COORDINATION_PLAN_TOOLS]) expect(entries, name).toContain(name);
    // The plan-file tools are the only workspace write path: no general file write is
    // mounted. The coordination plan tools write Hub state instead, never a file.
    expect(plugin(planner, 'tool-fs')!.config).toMatchObject({ write: false, edit: false });
    // No plan tool carries an escalation field in the composition either.
    const names = planner.plugins.map(entry => entry.name);
    expect(names).not.toContain('@deepseek-ai/dsh-tool-str-replace-editor');
  });

  it('withholds every plan tool from every other role', async () => {
    const { presets } = await composition();
    for (const preset of [presets[0]!, presets[2]!, presets[3]!]) {
      const entries = preset.plugins.find(entry => entry.id === 'preset-tools');
      const list = (entries?.config?.allow ?? []) as string[];
      for (const name of ['write_plan', 'patch_plan', ...COORDINATION_PLAN_TOOLS]) expect(list, preset.definition.id + ' ' + name).not.toContain(name);
    }
  });

  it('pairs the conversation digest with read_conversation and the move tool with delete_team_file', async () => {
    const { presets } = await composition();
    expect(PRODUCT_TOOL_NAMES).toContain('get_conversation_digest');
    expect(PRODUCT_TOOL_NAMES).toContain('move_team_file');
    expect(WORKFLOW_DESIGN_TOOLS).not.toContain('get_conversation_digest');
    expect(WORKFLOW_DESIGN_TOOLS).not.toContain('move_team_file');
    for (const preset of presets) {
      const row = preset.plugins.find(entry => entry.id === 'preset-tools');
      const entries = row === undefined ? [...PRODUCT_TOOL_NAMES] : allowed(preset);
      expect(entries.includes('get_conversation_digest'), preset.definition.id + ' digest').toBe(entries.includes('read_conversation'));
      expect(entries.includes('move_team_file'), preset.definition.id + ' move').toBe(entries.includes('delete_team_file'));
      if (row !== undefined) expect(entries.every(name => PRODUCT_TOOL_NAMES.includes(name))).toBe(true);
    }
    const byId = new Map(presets.map(preset => [preset.definition.id, preset] as const));
    expect(allowed(byId.get('kanban-project-planner')!)).toContain('get_conversation_digest');
    expect(allowed(byId.get('kanban-project-planner')!)).toContain('move_team_file');
    expect(allowed(byId.get('kanban-project-manager')!)).toContain('get_conversation_digest');
    expect(allowed(byId.get('kanban-project-manager')!)).not.toContain('move_team_file');
    expect(allowed(byId.get('kanban-project-manager')!)).not.toContain('delete_team_file');
  });

  it('lets the planner plan and write cards but never administer a board', async () => {
    const { presets } = await composition();
    const entries = allowed(presets[1]!);
    for (const name of ['create_card', 'edit_card', 'delete_card', 'send_task_message', 'read_conversation', 'set_next_transition', 'decision_request', 'create_note', 'delete_team_file', ...COORDINATION_PLAN_TOOLS]) {
      expect(entries, name).toContain(name);
    }
    for (const name of ['create_board', 'update_board', 'edit_board_yaml', 'add_stage', 'validate_workflow', 'revert_board']) {
      expect(entries, name).not.toContain(name);
    }
    // Every allowlisted name is a product tool, so a typo cannot silently allow nothing.
    expect(entries.every(name => PRODUCT_TOOL_NAMES.includes(name))).toBe(true);
  });

  it('declares card deletion for every role that may write a card, and not for the manager', async () => {
    const { presets } = await composition();
    // The catalog is what makes the tool reachable at all, and the role masks are what
    // narrow it; asserting both keeps the test from passing on composition alone.
    expect(PRODUCT_TOOL_NAMES).toContain('delete_card');
    // A preset without a role mask receives every registered product tool.
    const masked = presets.filter(preset => plugin(preset, 'preset-tools') !== undefined).map(preset => preset.definition.id);
    expect(masked.sort()).toEqual(['kanban-project-manager', 'kanban-project-planner']);
    const surface = (preset: (typeof presets)[number]): string[] => plugin(preset, 'preset-tools') === undefined
      ? [...PRODUCT_TOOL_NAMES]
      : PRODUCT_TOOL_NAMES.filter(name => allowed(preset).includes(name));
    const byId = new Map(presets.map(preset => [preset.definition.id, preset] as const));
    for (const id of ['kanban-workflow-operator', 'kanban-workflow-architect', 'kanban-project-planner']) {
      expect(surface(byId.get(id)!), id).toContain('delete_card');
    }
    expect(surface(byId.get('kanban-project-manager')!)).not.toContain('delete_card');
    // The manager keeps no card write and no plan write at all, not just the deletion.
    for (const name of ['create_card', 'edit_card', ...COORDINATION_PLAN_TOOLS]) {
      expect(allowed(byId.get('kanban-project-manager')!), name).not.toContain(name);
    }
  });
  it('exposes mark_coordination_work_done to card-working roles and not to the planner or manager', async () => {
    const { presets } = await composition();
    expect(PRODUCT_TOOL_NAMES).toContain('mark_coordination_work_done');
    const surface = (preset: (typeof presets)[number]): string[] => plugin(preset, 'preset-tools') === undefined
      ? [...PRODUCT_TOOL_NAMES]
      : PRODUCT_TOOL_NAMES.filter(name => allowed(preset).includes(name));
    const byId = new Map(presets.map(preset => [preset.definition.id, preset] as const));
    for (const id of ['kanban-workflow-operator', 'kanban-workflow-architect']) {
      expect(surface(byId.get(id)!), id).toContain('mark_coordination_work_done');
    }
    for (const id of ['kanban-project-planner', 'kanban-project-manager']) {
      expect(surface(byId.get(id)!), id).not.toContain('mark_coordination_work_done');
      expect(allowed(byId.get(id)!), id).not.toContain('mark_coordination_work_done');
    }
  });
  it('masks card deletion out of the manager surface through the shipped allowlist', async () => {
    const { presets } = await composition();
    const manager = presets.find(preset => preset.definition.id === 'kanban-project-manager')!;
    // The mask is what the host applies, so denying the name there is the real guarantee.
    const denied = PRODUCT_TOOL_NAMES.filter(name => !allowed(manager).includes(name));
    expect(denied).toContain('delete_card');
    expect(allowed(manager)).not.toContain('delete_card');
  });
  it('gives the manager no repository, web, delegation, or MCP capability', async () => {
    const { presets } = await composition();
    const manager = presets[2]!;
    const names = manager.plugins.map(entry => entry.name);
    for (const forbidden of [
      '@deepseek-ai/dsh-tool-bash', '@deepseek-ai/dsh-tool-pwsh', '@deepseek-ai/dsh-tool-fs',
      '@deepseek-ai/dsh-tool-fs-search', '@deepseek-ai/dsh-tool-web', '@deepseek-ai/dsh-tool-subagent',
      '@deepseek-ai/dsh-tool-subagent-fork', '@deepseek-ai/dsh-agent-instructions',
    ]) expect(names).not.toContain(forbidden);
    expect(plugin(manager, 'preset-tools')!.config).toMatchObject({ denyMcp: true });
    expect(manager.plugins.map(entry => entry.id).sort()).toEqual(['compaction', 'kanban-skills', 'persona', 'preset-tools', 'skill-filesystem', 'time-context', 'tool-skill']);
  });

  it('lets the manager read, note, message, and route without writing a card', async () => {
    const { presets } = await composition();
    const entries = allowed(presets[2]!);
    for (const name of ['get_card', 'get_cards', 'list_cards', 'get_workflow_summary', 'create_note', 'update_note', 'send_task_message', 'read_conversation', 'list_allowed_transitions', 'set_next_transition', 'pause_task', 'resume_task', 'decision_request']) {
      expect(entries, name).toContain(name);
    }
    for (const name of ['create_card', 'edit_card', 'delete_card', 'create_team_file', 'read_team_file', 'create_board', 'update_board', ...COORDINATION_PLAN_TOOLS]) {
      expect(entries, name).not.toContain(name);
    }
    expect(entries.every(name => PRODUCT_TOOL_NAMES.includes(name))).toBe(true);
  });

  it('resolves each preset skill after relocation without depending on a checkout or cwd', async () => {
    const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    expect(manifest.files).toContain('presets');
    expect(manifest.exports['./package.json']).toBe('./package.json');
    expect(manifest.exports['./preset-tools']).toBeDefined();
    const directory = await mkdtemp(path.join(tmpdir(), 'dsh-kanban-preset-'));
    temporaryRoots.push({ directory, canonical: await realpath(directory) });
    for (const entry of ['package.json', 'cordis.patch.yml', 'presets']) {
      await cp(path.join(root, entry), path.join(directory, entry), { recursive: true });
    }
    const baseUrl = pathToFileURL(path.join(directory, 'cordis.patch.yml')).href;
    const { presets } = await composition();
    for (const { definition, plugins } of presets) {
      const provider = plugin({ plugins }, 'kanban-skills')!;
      const expression = provider.config!.bundledSkillDir as Expression;
      expect(expression.__jsExpr).not.toContain(root);
      const resolved = evaluate(expression, baseUrl);
      expect(await realpath(resolved)).toBe(await realpath(path.join(directory, 'presets/skills')));
      const skill = await readFile(path.join(resolved, definition.skill, 'SKILL.md'), 'utf8');
      const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill);
      expect(frontmatter, definition.skill).not.toBeNull();
      const metadata = parseDocument(frontmatter![1]!).toJS();
      expect(metadata.name).toBe(definition.skill);
      expect(metadata.description.length).toBeGreaterThan(20);
      const improvement = await readFile(path.join(resolved, 'kanban-workflow-improvement', 'SKILL.md'), 'utf8');
      const improvementFrontmatter = /^---\n([\s\S]*?)\n---\n/.exec(improvement);
      expect(improvementFrontmatter, 'kanban-workflow-improvement').not.toBeNull();
      expect(parseDocument(improvementFrontmatter![1]!).toJS().name).toBe('kanban-workflow-improvement');
    }
  });

  it('keeps progressive resources bounded and all local links inside the shipped package', async () => {
    const files = await markdownFiles(skillRoot);
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) {
      const content = await readFile(file, 'utf8');
      expect(content.length, path.relative(root, file)).toBeLessThan(7000);
      expect(content).not.toMatch(/\/Users\/|private-dsh|projects\/worktrees/);
      for (const match of content.matchAll(/\]\(<?([^\s)>]+)>?\)/g)) {
        const link = match[1]!;
        if (/^[a-z]+:/.test(link) || link.startsWith('#')) continue;
        const target = path.resolve(path.dirname(file), link.split('#')[0]!);
        expect(target.startsWith(root + path.sep), link).toBe(true);
        await readFile(target, 'utf8');
      }
    }
  });

  it('validates complete reference examples with the real workflow parser', async () => {
    let examples = 0;
    for (const file of await markdownFiles(skillRoot)) {
      const content = await readFile(file, 'utf8');
      for (const match of content.matchAll(/```ya?ml\n([\s\S]*?)\n```/g)) {
        const yaml = match[1]!;
        if (!/^columns:/m.test(yaml)) continue;
        const workflow = parseWorkflow(yaml);
        expect(workflow.columns.length).toBeGreaterThan(0);
        examples++;
      }
    }
    expect(examples).toBeGreaterThan(0);
  });
});

/**
 * Instruction coverage, not live-model behavior: these checks prove the shipped
 * persona, skill, and references state the authoring rules this change agreed,
 * on top of the stage-contract and batch-authoring model from main.
 */
describe('workflow architect authoring guidance', () => {
  async function guidance() {
    const { presets } = await composition();
    return {
      persona: plugin(presets[0]!, 'persona')!.config!.prefix as string,
      skill: await readFile(path.join(skillRoot, 'kanban-workflow-design/SKILL.md'), 'utf8'),
      operations: await readFile(path.join(skillRoot, 'kanban-workflow-design/references/operations.md'), 'utf8'),
      batch: await readFile(path.join(skillRoot, 'kanban-workflow-design/references/batch-authoring.md'), 'utf8'),
    };
  }

  it('treats an unresolved route as a decision and never as agreement', async () => {
    const { persona, skill } = await guidance();
    expect(persona).toContain('decision_request');
    expect(persona).toContain('a suggestion is not agreement');
    expect(skill).toContain('not assent to save');
    expect(persona).toContain('even when goal, ownership, and completion stay fixed');
    expect(skill).toContain('even when the goal, stage ownership, and completion criteria stay fixed');
    expect(skill).toContain('`decision_request`');
  });

  it('presents the complete design once, before any candidate', async () => {
    const { persona, skill } = await guidance();
    expect(persona).toContain('Approve the design before drafting');
    expect(persona).toContain('Ask for explicit approval');
    expect(persona).not.toContain('every stage and every transition');
    expect(skill).toContain('complete design in plain language');
    expect(skill).toContain('Every transition or named exit shown carries its origin, destination, and trigger or condition');
    expect(skill).not.toContain('every stage and every transition');
    expect(skill).toContain('clear assent in chat approves it');
    expect(skill).toContain('no per-route confirmation');
  });

  it('separates additions, changes, and removals from retained behavior', async () => {
    const { persona, skill, batch } = await guidance();
    expect(skill).toContain('additions, changes, and removals');
    expect(skill).toContain('retained behavior');
    expect(skill).toContain('changed exits and defaults');
    expect(skill).toContain('Drop unapproved behavior');
    expect(batch).toContain('remove or renew approval');
  });

  it('reviews the whole diagram for a new workflow and previews only on request', async () => {
    const { persona, skill } = await guidance();
    expect(persona).toContain('organizes the whole drawing');
    expect(persona).toContain('main path');
    expect(persona).toContain('diagram preview only when asked');
    expect(skill).toContain('without waiting for a layout request');
    expect(skill).toContain('A new workflow organizes the whole drawing');
    expect(skill).toContain('for a requested preview only');
  });

  it('limits an edit to new stages and preserves existing authored layout', async () => {
    const { persona, skill } = await guidance();
    expect(persona).toContain('places only newly added stages and their connections');
    expect(persona).toContain('preserving existing authored positions, sizes, connection layouts');
    expect(skill).toContain('arranges only new stages and connections');
    expect(skill).toContain('preserving existing authored positions, sizes, connection layouts');
    expect(skill).toContain('instruction-only edit writes no layout');
    expect(skill).toContain('never create a temporary board');
  });

  it('allows a single question page or none when the design is settled', async () => {
    const { skill, batch } = await guidance();
    expect(skill).toMatch(/a single page when one material question remains|a single page when one remains/);
    expect(skill).toContain('send no page when nothing remains');
    expect(skill).not.toContain('none when everything is settled');
    // R0's limiting rule and its later-round skip path must not survive.
    expect(skill).not.toContain('Ask before proposing when an open answer would change the goal, stage ownership, or completion criteria');
    expect(batch).not.toContain('would change the goal, the stage ownership, or the completion criteria');
    // The reviewed minimum alone fails these cases, so it must not stand as written.
    expect(skill).not.toContain('for 3–5 useful pages per turn, then');
  });

  it('requires a plan comparison and the reviewed candidate digest, separate from structural review', async () => {
    const { batch, operations } = await guidance();
    expect(batch).toContain('Compare the candidate with the agreed design');
    expect(batch).toContain('treat a shifted default as a difference even when its YAML is unchanged');
    expect(batch).toContain('`validate_workflow` checks structure only');
    expect(batch).toContain('quote the reviewed digest');
    expect(operations).toContain('`expect_sha256` (refuse unless the digest matches)');
    expect(operations).toContain('A dry run returns its digest and report, not the candidate YAML or diff');
  });

  it('requires deriving an implicit default that the report does not show', async () => {
    const { skill, batch } = await guidance();
    expect(batch).toContain('an added stage appears only by id and an implicit default is not reported');
    expect(batch).toContain("derive each stage's effective destination");
    expect(batch).toContain('a default that follows stage order when no list is authored');
    expect(batch).toContain('treat a shifted default as a difference');
    expect(batch).toContain('If unreconciled, do not save');
    // The reviewed false claim about the report's capability must be gone.
    expect(skill).not.toContain('shows the routes, exits, and defaults that save would write');
  });

  it('measures edits with the non-preview geometry tool and reserves rendering for requested previews', async () => {
    const { persona, skill } = await guidance();
    expect(skill).toContain("Measure an edit's unsaved candidate with `layout_metrics`");
    expect(skill).toContain('for a requested preview only');
    expect(skill).toContain('never create a temporary board');
    expect(persona).toContain('Never change routing to improve the picture');
    expect(persona).toContain('show a diagram preview only when asked');
  });

  it('states the real-board constraint of the geometry tools and the boardless fallback', async () => {
    const { skill, operations } = await guidance();
    expect(skill).toContain('`layout_metrics`');
    expect(skill).toContain('Both need a real board id');
    expect(skill).toContain('boardless candidate');
    expect(operations).toContain('Both need a real board id');
    expect(operations).toContain('boardless candidate');
  });

  it('requires investigation and an opening Decision Request before a recommendation', async () => {
    const { persona, skill, batch } = await guidance();
    expect(persona).toContain('Never propose before aligning');
    expect(persona).toContain('Read the exact workflow');
    expect(persona).toContain('open a decision_request round and stop before recommending a solution');
    expect(skill).toContain('Open each design or revision with a diagnosis and `decision_request`');
    expect(skill).toContain('Ask a short, adaptive round on open material choices');
    // Knowing the exact scope does not resolve an open completion or routing choice.
    for (const text of [persona, skill]) {
      expect(text).toContain('purpose and scope are clear and no material choice is open');
      expect(text).toMatch(/use one page to confirm or correct your interpretation/i);
    }
    expect(skill).toContain('End the turn before recommending.');
    expect(skill).toContain('A read-only inquiry needs no opening round');
    expect(skill).toContain('After alignment, send no page when nothing remains');
    expect(batch).toContain('After the opening round in the [design skill](../SKILL.md#discover-and-interview), ask a short, adaptive `decision_request` batch only while');
    expect(batch).not.toContain('. Ask a short, adaptive `decision_request` batch only while');
    expect(skill).toContain('settle every unresolved material route, rework, exit, or implicit/default change');
    expect(skill).toContain('even when the goal, stage ownership, and completion criteria stay fixed');
  });

  it('makes example cards evidence, never standing policy', async () => {
    const { persona, skill } = await guidance();
    expect(persona).toMatch(/NEVER let supplied or discovered example cards bias the workflow/);
    expect(persona).toContain('never a template');
    expect(persona).toContain('another card in the same role');
    expect(persona).toContain('ask through decision_request instead of encoding an assumption');
    expect(skill).toContain('## Keep example cards out of standing policy');
    expect(skill).toContain('Verify the general gap against the workflow contract');
    expect(skill).toContain('substitute a different card in the same role');
    expect(skill).toContain('ask through `decision_request`');
  });

  it('approves the complete design before any candidate YAML, preview, or dry run', async () => {
    const { persona, skill, batch, operations } = await guidance();
    expect(persona).toContain('Draft no workflow YAML, preview, or dry-run candidate before that approval');
    expect(persona).toContain('ask for separate candidate approval only where the standing contract requires it');
    expect(persona).toContain('obtaining design approval before drafting a material change');
    expect(skill).toContain('Draft no workflow YAML, preview, or dry-run candidate before that approval');
    expect(skill).toContain('ask for separate candidate approval only where the standing contract requires it');
    expect(skill).toContain('for a material change, realign and get design approval before drafting it');
    expect(batch).toContain('Compose no candidate before explicit approval of the complete design');
    expect(batch).toContain('Obtain explicit approval of that exact candidate before applying');
    expect(batch).toContain('For a stale preview or a changed candidate');
    expect(batch).toContain('obtain fresh explicit candidate approval');
    expect(batch).toContain('If the design changes materially, align and approve it before composing the replacement');
    expect(batch).not.toContain('where candidate approval is required');
    expect(skill).toContain('before authoring or reviewing stage text');
    expect(skill).toContain('impacts, and publishing scope');
    expect(operations).toContain('apply prerequisites first and report per board');
    expect(operations).toContain('review the exact candidate and diff for any routing change');
    expect(operations).toContain('Present validation and impacts with the change, then obtain approval to save');
    expect(operations).toContain('Simple non-routing edits need no extra approval unless required by their contract');
    const candidateReview = await readFile(path.join(skillRoot, 'kanban-workflow-design/references/candidate-approval.md'), 'utf8');
    expect(candidateReview).toContain('A report is not the candidate');
    expect(candidateReview).toContain('match its SHA-256 to the dry-run digest');
    expect(candidateReview).toContain('`expect_sha256`');
    expect(candidateReview).toContain('stop without saving');
    expect(candidateReview).toContain('Do not save routing through a focused operation that can rebase');
    expect(candidateReview).toContain('using both `expected_revision` and `expect_sha256`');
    expect(candidateReview).toContain('A stale base invalidates impact approval even if the YAML digest is unchanged');
    expect(persona).toContain('upgrade plugins without a request');
  });

  it('preserves the graph and aligns material routing before the final design', async () => {
    const { persona, skill, batch } = await guidance();
    expect(persona).toContain('keep the existing stage-and-route graph by default');
    expect(persona).toContain('implicit/default change');
    expect(skill).toContain('Preserve the existing stage-and-route graph by default');
    expect(skill).toContain('implicit/default change');
    expect(batch).toContain('Preserve the stage-and-route graph by default');
    expect(batch).toContain('before the design is final');
  });

  it('scopes the full map to new or broad work and summarizes a narrow edit', async () => {
    const { persona, skill } = await guidance();
    for (const text of [persona, skill]) {
      expect(text).toContain('full stage-and-route map');
      expect(text).toContain('new or broad design');
      expect(text).toContain('narrow edit');
      expect(text).toMatch(/summariz(e|es) (what stays|retained behavior)/);
      expect(text).toMatch(/omit(s)? (no )?unaffected routes|lists no unaffected route/);
      // The unconditional full-map command must not survive anywhere.
      expect(text).not.toContain('every stage and every transition');
    }
    expect(skill).toContain('Every transition or named exit shown carries its origin, destination, and trigger or condition');
  });

  it('aligns effective routes before approval and rechecks the candidate after it', async () => {
    const { persona, skill, batch } = await guidance();
    for (const text of [persona, skill]) {
      expect(text).toContain('Before approval, compare current and proposed effective routes');
      expect(text).toContain('order-derived defaults');
    }
    expect(skill).toContain('including an order-derived default');
    expect(batch).toContain('compare current and proposed effective routes');
    expect(batch).toContain('order-derived defaults and indirect effects');
    expect(batch).toContain('settle any material shift before the design is final');
    // The design checkpoint precedes approval; the candidate checkpoint follows it.
    const comparison = skill.indexOf('Before approval, compare current and proposed effective routes');
    const approval = skill.indexOf('Ask once for explicit approval of that design');
    const candidate = skill.indexOf('review the exact candidate');
    expect(comparison).toBeGreaterThan(0);
    expect(comparison).toBeLessThan(approval);
    expect(approval).toBeLessThan(candidate);
  });

  it('compares an edit candidate with the saved drawing at comparable card counts', async () => {
    const { skill } = await guidance();
    expect(skill).toContain('compare it with the saved drawing');
    expect(skill).toContain('comparable card counts');
    expect(skill).not.toContain("Measure an edit's unsaved candidate with `layout_metrics`; reserve");
    expect(skill).toContain('automatic placement for displacement or clutter');
    expect(skill).toContain('even when authored positions are unchanged');
    expect(skill).toContain('An instruction-only edit writes no layout');
  });
});

/**
 * Deterministic tool-fixture behavior for the agreed authoring scenarios. None of
 * this exercises a live model or the owner's profile; it proves the shipped tools
 * support the requested review and scoped-write path.
 */
const DELIVERY = `# Authored delivery flow
name: Delivery
initial_column: intake
columns:
  - id: intake
    label: Intake
    allowed_transitions: [build]
    position: {x: 0, y: 0}
    size: {width: 280, height: 180}
  - id: build
    label: Build
    allowed_transitions: [review]
    position: {x: 400, y: 0}
    size: {width: 280, height: 180}
  - id: review
    label: Review
    allowed_transitions:
      - to: build
        when: When changes are required
      - to: done
    position: {x: 800, y: 0}
    size: {width: 280, height: 180}
  - id: done
    label: Done
    allowed_transitions: []
    position: {x: 1200, y: 0}
    size: {width: 280, height: 180}
connections:
  - from: review
    to: build
    source: {side: left, at: 2}
    segments:
      - {axis: x, offset: 24}
`;

const SUBFLOW = `name: Subflow
initial_column: intake
columns:
  - id: intake
    label: Intake
    position: {x: 0, y: 0}
  - id: done
    label: Done
    allowed_transitions: []
    position: {x: 400, y: 0}
`;

type ToolFixture = Awaited<ReturnType<typeof fixture>> & { tools: ToolDefinition[] };
const toolFixtures: ToolFixture[] = [];
afterEach(async () => {
  for (const value of toolFixtures.splice(0).reverse()) await value.close();
});

function execution(sessionId = 'ordinary-session'): ToolRunContext {
  return { signal: new AbortController().signal, agent: { id: sessionId }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext;
}

async function toolFixture(): Promise<ToolFixture> {
  const f = await fixture();
  const value: ToolFixture = { ...f, tools: productToolDefinitions(f.app) };
  toolFixtures.push(value);
  return value;
}

async function runTool(f: ToolFixture, name: string, args: Record<string, unknown>, sessionId?: string): Promise<any> {
  const definition = f.tools.find(candidate => candidate.name === name);
  if (!definition) throw new Error('Missing tool ' + name);
  return definition.execute(args, execution(sessionId));
}

async function authoredBoard(f: ToolFixture, boardId: string): Promise<string> {
  return (await runTool(f, 'get_board_yaml', { board_id: boardId })).yaml;
}

async function boardWith(f: ToolFixture, yaml: string): Promise<string> {
  const created = await runTool(f, 'create_board', { hub_id: f.hub.id, name: 'Authored ' + Math.random().toString(36).slice(2, 8), workflow_yaml: yaml });
  expect(created.saved).toBe(true);
  return created.id;
}

function stageTransitionTargets(yaml: string, stageId: string): string[] {
  return (parseWorkflow(yaml).columns.find(column => column.id === stageId)?.allowedTransitions ?? []).map(rule => rule.to);
}

describe('workflow architect authoring scenarios', () => {
  it('validates a new workflow with a rework branch and measures its unsaved drawing', async () => {
    const f = await toolFixture();
    const reviewed = await runTool(f, 'validate_workflow', { yaml: DELIVERY });
    expect(reviewed.valid).toBe(true);
    expect(reviewed.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(Array.isArray(reviewed.warnings)).toBe(true);
    expect(stageTransitionTargets(DELIVERY, 'review')).toEqual(['build', 'done']);

    const before = await authoredBoard(f, f.board.id);
    const measured = await runTool(f, 'layout_metrics', { board_id: f.board.id, yaml: DELIVERY, cards: 'empty' });
    expect(measured.metrics).toMatchObject({
      crossings: expect.any(Number), segmentsThroughStages: expect.any(Number),
      folds: expect.any(Number), totalLength: expect.any(Number),
    });
    expect(Array.isArray(measured.metrics.problems)).toBe(true);
    // Measuring the candidate never writes it to the board.
    expect(await authoredBoard(f, f.board.id)).toBe(before);

    // A candidate route outside the plan fails review, so it must be removed or realigned.
    const outsidePlan = await runTool(f, 'validate_workflow', { yaml: DELIVERY.replace('to: done', 'to: ghost') });
    expect(outsidePlan.valid).toBe(false);
    expect(outsidePlan.problems.length).toBeGreaterThan(0);
  });

  it('inserts a stage and changes one existing exit without touching unrelated authored content', async () => {
    const f = await toolFixture();
    const boardId = await boardWith(f, DELIVERY);
    const untouched = ['intake', 'review', 'done'];
    const blocks = new Map(await Promise.all(untouched.map(async id => [
      id, (await runTool(f, 'get_stage', { board_id: boardId, stage_id: id })).yaml,
    ] as const)));
    const buildBefore = (await runTool(f, 'get_stage', { board_id: boardId, stage_id: 'build' })).yaml;

    const added = await runTool(f, 'add_stage', { board_id: boardId, after: 'build', stage_yaml: 'id: verify\nlabel: Verify\nallowed_transitions: [done]' });
    expect(added.saved).toBe(true);
    expect(added.report.stages).toContainEqual({ stage: 'verify', change: 'added' });

    const routed = await runTool(f, 'set_stage_routes', { board_id: boardId, stage_id: 'build', transitions: [{ to: 'verify', when: 'When the build passes' }] });
    expect(routed.saved).toBe(true);
    expect(routed.report.valid).toBe(true);

    const text = await authoredBoard(f, boardId);
    expect(text).toContain('# Authored delivery flow');
    expect(parseWorkflow(text).columns.map(column => column.id)).toEqual(['intake', 'build', 'verify', 'review', 'done']);
    expect(stageTransitionTargets(text, 'build')).toEqual(['verify']);
    expect(stageTransitionTargets(text, 'verify')).toEqual(['done']);
    // The rework branch and every unrelated stage keep their authored block.
    expect(stageTransitionTargets(text, 'review')).toEqual(['build', 'done']);
    for (const id of untouched) {
      expect((await runTool(f, 'get_stage', { board_id: boardId, stage_id: id })).yaml, id).toBe(blocks.get(id));
    }
    const buildAfter = (await runTool(f, 'get_stage', { board_id: boardId, stage_id: 'build' })).yaml;
    const withoutRoutes = (block: string) => block.split('\n')
      .filter(line => !/^\s*allowed_transitions:/.test(line) && !/^\s*- to:/.test(line) && !/^\s*when:/.test(line))
      .join('\n');
    expect(withoutRoutes(buildAfter)).toBe(withoutRoutes(buildBefore));
  });

  it('writes an instruction without changing the authored layout', async () => {
    const f = await toolFixture();
    const boardId = await boardWith(f, DELIVERY);
    const before = await authoredBoard(f, boardId);
    const written = await runTool(f, 'set_stage_prompt', { board_id: boardId, stage_id: 'review', prompt: 'Confirm the change against the plan.' });
    expect(written.saved).toBe(true);
    const after = await authoredBoard(f, boardId);
    expect(after).toContain('on_enter_prompt: Confirm the change against the plan.');
    const layoutLines = (text: string) => text.split('\n').filter(line => /position:|size:|connections:/.test(line));
    expect(layoutLines(after)).toEqual(layoutLines(before));
    const parsedBefore = parseWorkflow(before);
    const parsedAfter = parseWorkflow(after);
    expect(parsedAfter.columns.map(column => column.position)).toEqual(parsedBefore.columns.map(column => column.position));
    expect(parsedAfter.columns.map(column => column.size)).toEqual(parsedBefore.columns.map(column => column.size));
    expect(parsedAfter.connections).toEqual(parsedBefore.connections);
  });

  it('identifies a structurally valid route the approved plan does not include', async () => {
    const f = await toolFixture();
    // The route inventory agreed in conversation. This comparison models the
    // guidance's pre-save plan check; the shipped instruction is the only guard.
    const approved: Record<string, string[]> = { intake: ['build'], build: ['review'], review: ['build', 'done'], done: [] };
    const redirect = DELIVERY.replace('      - to: done', '      - to: intake');
    const structural = await runTool(f, 'validate_workflow', { yaml: redirect });
    expect(structural.valid).toBe(true);
    expect(structural.problems).toEqual([]);
    const differences = parseWorkflow(redirect).columns.flatMap(column => {
      const expected = approved[column.id] ?? [];
      const actual = (column.allowedTransitions ?? []).map(rule => rule.to);
      return expected.join(',') === actual.join(',') ? [] : [{ stage: column.id, expected, actual }];
    });
    expect(differences).toEqual([{ stage: 'review', expected: ['build', 'done'], actual: ['build', 'intake'] }]);
  });

  it('measures a scoped layout candidate without writing and applies it without moving existing geometry', async () => {
    const f = await toolFixture();
    const boardId = await boardWith(f, DELIVERY);
    const before = await authoredBoard(f, boardId);
    const connectionsBefore = parseWorkflow(before).connections;
    expect(connectionsBefore).toHaveLength(1);
    const untouched = ['intake', 'build', 'review', 'done'];
    const blocks = new Map(await Promise.all(untouched.map(async id => [
      id, (await runTool(f, 'get_stage', { board_id: boardId, stage_id: id })).yaml,
    ] as const)));

    // A cluttered candidate and its correction are both measured unsaved: no preview is attached.
    const stageBlock = (y: number) => '  - id: verify\n    label: Verify\n    allowed_transitions: []\n    position: {x: 1200, y: ' + String(y) + '}\n    size: {width: 280, height: 180}\n  - id: done';
    const clutteredMetrics = (await runTool(f, 'layout_metrics', { board_id: boardId, yaml: before.replace('  - id: done', stageBlock(0)), cards: 'empty' })).metrics;
    expect(clutteredMetrics.problems).toContainEqual(expect.objectContaining({ kind: 'stages-overlap', stages: expect.arrayContaining(['done', 'verify']) }));
    const correctedMetrics = (await runTool(f, 'layout_metrics', { board_id: boardId, yaml: before.replace('  - id: done', stageBlock(300)), cards: 'empty' })).metrics;
    expect(correctedMetrics.problems.some((problem: { kind: string }) => problem.kind === 'stages-overlap')).toBe(false);
    expect(await authoredBoard(f, boardId)).toBe(before);

    // Apply the corrected candidate through scoped writes only.
    expect((await runTool(f, 'add_stage', { board_id: boardId, after: 'review', stage_yaml: 'id: verify\nlabel: Verify\nallowed_transitions: []' })).saved).toBe(true);
    expect((await runTool(f, 'set_layout', { board_id: boardId, positions: { verify: { x: 1200, y: 300 } }, sizes: { verify: { width: 280, height: 180 } } })).saved).toBe(true);
    for (const id of untouched) {
      expect((await runTool(f, 'get_stage', { board_id: boardId, stage_id: id })).yaml, id).toBe(blocks.get(id));
    }
    const applied = parseWorkflow(await authoredBoard(f, boardId));
    expect(applied.connections).toEqual(connectionsBefore);
    const verify = applied.columns.find(column => column.id === 'verify');
    expect(verify?.position).toEqual({ x: 1200, y: 300 });
    expect(verify?.size).toEqual({ width: 280, height: 180 });
    // The saved drawing measures exactly like the measured candidate.
    expect((await runTool(f, 'layout_metrics', { board_id: boardId, cards: 'empty' })).metrics).toEqual(correctedMetrics);
  });

  it('compares an insertion candidate with the saved drawing before applying it', async () => {
    const f = await toolFixture();
    const boardId = await boardWith(f, SUBFLOW);
    const saved = (await runTool(f, 'layout_metrics', { board_id: boardId, cards: 'empty' })).metrics;
    const candidate = SUBFLOW.replace('  - id: done', '  - id: verify\n    label: Verify\n    allowed_transitions: []\n  - id: done');
    const measured = (await runTool(f, 'layout_metrics', { board_id: boardId, yaml: candidate, cards: 'empty' })).metrics;
    // Comparable card counts expose the automatic placement the inserted stage gains.
    expect(measured).not.toEqual(saved);
    expect(await authoredBoard(f, boardId)).toBe(SUBFLOW);
    // An instruction-only edit leaves the saved drawing's metrics unchanged.
    expect((await runTool(f, 'set_stage_prompt', { board_id: boardId, stage_id: 'intake', prompt: 'Confirm the request.' })).saved).toBe(true);
    expect((await runTool(f, 'layout_metrics', { board_id: boardId, cards: 'empty' })).metrics).toEqual(saved);
  });

  it('reports an added stage but not the implicit default that insertion shifts', async () => {
    const f = await toolFixture();
    const boardId = await boardWith(f, SUBFLOW);
    const intakeBefore = (await runTool(f, 'get_stage', { board_id: boardId, stage_id: 'intake' })).yaml;
    const before = parseWorkflow(await authoredBoard(f, boardId));
    // An ordinary stage with no authored list defaults to the following stage.
    expect(defaultDestination(before, 'intake')?.id).toBe('done');
    // Design checkpoint: the agreed insertion position already implies intake -> verify,
    // so the plan can compare effective routes before any candidate YAML is drafted.
    const planned = {
      ...before,
      columns: [before.columns[0]!, { id: 'verify', name: 'Verify' }, ...before.columns.slice(1)],
    };
    expect(defaultDestination(planned, 'intake')?.id).toBe('verify');

    const preview = await runTool(f, 'add_stage', { board_id: boardId, after: 'intake', stage_yaml: 'id: verify\nlabel: Verify\nallowed_transitions: []', dry_run: true });
    expect(preview.saved).toBe(false);
    // The report names the added stage only; intake's changed effective default is silent.
    expect(preview.report.stages).toEqual([{ stage: 'verify', change: 'added' }]);

    const candidate = SUBFLOW.replace('  - id: done', '  - id: verify\n    label: Verify\n    allowed_transitions: []\n  - id: done');
    const approvedDigest = createHash('sha256').update(candidate).digest('hex');
    expect(preview.sha256).toBe(approvedDigest);
    expect(await authoredBoard(f, boardId)).toBe(SUBFLOW);
    const args = { board_id: boardId, after: 'intake', stage_yaml: 'id: verify\nlabel: Verify\nallowed_transitions: []' };
    const refused = await runTool(f, 'add_stage', { ...args, expect_sha256: '0'.repeat(64) });
    expect(refused).toMatchObject({ saved: false, error: { code: 'EXPECTED_SHA256_MISMATCH' } });
    expect(await authoredBoard(f, boardId)).toBe(SUBFLOW);
    expect((await runTool(f, 'add_stage', { ...args, expect_sha256: approvedDigest })).saved).toBe(true);
    expect(await authoredBoard(f, boardId)).toBe(candidate);
    const after = parseWorkflow(candidate);
    expect(defaultDestination(after, 'intake')?.id).toBe('verify');
    // Intake's authored block never changed; only its effective default did.
    expect(after.columns.find(column => column.id === 'intake')?.allowedTransitions).toBeUndefined();
    expect((await runTool(f, 'get_stage', { board_id: boardId, stage_id: 'intake' })).yaml).toBe(intakeBefore);
  });


  it('refuses a stale routing replacement with unchanged candidate bytes and refreshed card impacts', async () => {
    const f = await toolFixture();
    const baseline = SUBFLOW.replace('    label: Intake', '    label: Intake\n    allowed_transitions: [done]');
    const boardId = await boardWith(f, baseline);
    const task = await taskWithConversation(f.app, { boardId, projectId: f.project.id, title: 'Active task', description: '' });
    await f.app.whenSettled();
    const candidate = baseline.replace('allowed_transitions: [done]', 'allowed_transitions: []');
    const before = await runTool(f, 'get_board_yaml', { board_id: boardId });
    const args = { board_id: boardId, workflow_yaml: candidate, detail: 'full' };
    const reviewed = await runTool(f, 'update_board', { ...args, expected_revision: before.hubRevision, dry_run: true });
    expect(reviewed.report.affectedCards).toEqual([]);

    const declaration = await runTool(f, 'set_next_transition', { column_id: 'done', reason: 'Ready to finish.' }, task.sessionIds[0]!);
    expect(declaration.recorded).toMatchObject({ columnId: 'done' });
    const current = await runTool(f, 'get_board_yaml', { board_id: boardId });
    expect(current.yaml).toBe(baseline);
    expect(current.hubRevision).toBeGreaterThan(reviewed.hubRevision);
    const stale = await runTool(f, 'update_board', { ...args, expected_revision: reviewed.hubRevision, expect_sha256: reviewed.sha256 });
    expect(stale).toMatchObject({ saved: false, error: { code: 'REVISION_CONFLICT' } });
    expect(await authoredBoard(f, boardId)).toBe(baseline);

    const refreshed = await runTool(f, 'update_board', { ...args, expected_revision: current.hubRevision, dry_run: true });
    expect(refreshed.sha256).toBe(reviewed.sha256);
    expect(refreshed.report.affectedCards).toContainEqual({ taskId: task.id, stage: 'intake', reason: 'route-removed' });
    const saved = await runTool(f, 'update_board', { ...args, expected_revision: refreshed.hubRevision, expect_sha256: refreshed.sha256 });
    expect(saved.saved).toBe(true);
    expect(await authoredBoard(f, boardId)).toBe(candidate);
  });
});

describe('workflow improvement skill', () => {
  const improvementRoot = path.join(skillRoot, 'kanban-workflow-improvement');

  async function allFiles(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = await Promise.all(entries.map(entry => {
      const target = path.join(directory, entry.name);
      return entry.isDirectory() ? allFiles(target) : [target];
    }));
    return files.flat();
  }

  it('ships the skill with valid frontmatter, references, and the digest script', async () => {
    const skill = await readFile(path.join(improvementRoot, 'SKILL.md'), 'utf8');
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill);
    expect(frontmatter).not.toBeNull();
    const metadata = parseDocument(frontmatter![1]!).toJS();
    expect(metadata.name).toBe('kanban-workflow-improvement');
    expect(metadata.description).toContain('Workflow Architect');
    expect(metadata.description).toContain('cards');
    for (const phase of ['1. Scope', '2. Aggregate evidence', '3. Card deep dive', '4. Diagnosis', '5. Design', '6. Apply and close']) {
      expect(skill, phase).toContain(phase);
    }
    for (const file of ['references/evidence-sources.md', 'references/batch-summary-prompt.md', 'references/cycle-report.md', 'scripts/session-digest.py']) {
      expect((await readFile(path.join(improvementRoot, file), 'utf8')).length, file).toBeGreaterThan(100);
    }
  });

  it('links the design skill in design and apply without restating its rules', async () => {
    const skill = await readFile(path.join(improvementRoot, 'SKILL.md'), 'utf8');
    const designStart = skill.indexOf('### 5. Design');
    const applyStart = skill.indexOf('### 6. Apply and close');
    const rulesStart = skill.indexOf('## Extract method into a skill');
    expect(designStart).toBeGreaterThan(0);
    expect(applyStart).toBeGreaterThan(designStart);
    expect(rulesStart).toBeGreaterThan(applyStart);
    const design = skill.slice(designStart, applyStart);
    const apply = skill.slice(applyStart, rulesStart);
    for (const link of ['../kanban-workflow-design/references/batch-authoring.md', '../kanban-workflow-design/references/operations.md']) {
      expect(design, link).toContain(link);
    }
    for (const link of ['../kanban-workflow-design/references/candidate-approval.md', '../kanban-workflow-design/references/operations.md']) {
      expect(apply, link).toContain(link);
    }
    for (const restated of [
      'Draft no workflow YAML', 'preview_workflow_batch', 'apply_workflow_batch',
      'quote the reviewed digest', 'expect_sha256', 'layout_metrics', 'render_workflow_diagram',
      'compare current and proposed effective routes', 'order-derived defaults', 'clear assent in chat',
      'Show full YAML only on request',
    ]) {
      expect(skill, restated).not.toContain(restated);
    }
  });

  it('states the standing rules and the extraction rule', async () => {
    const skill = await readFile(path.join(improvementRoot, 'SKILL.md'), 'utf8');
    for (const phrase of [
      'Cards are evidence, not a model',
      'counts and paraphrases',
      'personal data, production data, or credentials',
      'Delete temporary files',
      'Routes change only after alignment with the person',
      'stage-and-route graph stays by default',
      'engine enforces',
      'only an instruction to an agent',
      'decision_request',
      'Write nothing by default',
      'name no default location',
      'no version with the board',
      'takes effect immediately',
      'The stage instruction keeps the contract',
      'The skill takes the method',
      'too large to read at once',
      'the same procedure repeats in several stages',
      'a prompt embeds code',
      'Recommend nothing until the person answers',
      'never as a model for a stage rule',
    ]) {
      expect(skill, phrase).toContain(phrase);
    }
  });

  it('stays generic and free of domain and originating-session vocabulary', async () => {
    const files = await allFiles(improvementRoot);
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) {
      const content = await readFile(file, 'utf8');
      expect(content, file).not.toMatch(/\b(deploy|merge|pull request|openspec|migration)s?\b/i);
      expect(content, file).not.toMatch(/\b(repository|repositories|git|gradle|test|tests)\b/i);
      expect(content, file).not.toMatch(/\b(3P|Gradle|Pessoal|retro|retros|retrospective|retrospectives|worktree|worktrees)\b|Quinto Andar|Open Spec|local-verification|code-review|shipping-pull-requests|card-retrospective|worktree-housekeeping/i);
      expect(content, file).not.toMatch(/\/Users\/|private-dsh|projects\/worktrees/);
    }
    const skill = await readFile(path.join(improvementRoot, 'SKILL.md'), 'utf8');
    expect(skill).toContain('Assume nothing about the medium');
    expect(skill).toContain('Ask what the workflow produces and which artifacts its cards leave');
  });
});
