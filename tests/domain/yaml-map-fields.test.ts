import { describe, expect, it } from 'vitest';
import { updateStage } from '../../src/domain/stage-update.js';
import { parseWorkflow } from '../../src/domain/workflow.js';

const BASE = [
  '# The delivery flow, authored by hand.',
  'name: Delivery Flow',
  'initial_column: a',
  'columns:',
  '  - id: a',
  '    label: A',
  '  - id: b',
  '    label: B',
  '',
].join('\n');

function withPrompt(value: string, base = BASE): string {
  const next = updateStage({ text: base, stageId: 'b', patch: { onEnterPrompt: value } }).text;
  expect(parseWorkflow(next).columns.find(column => column.id === 'b')?.onEnterPrompt).toBe(value);
  expect(parseWorkflow(next).columns.find(column => column.id === 'a')?.name).toBe('A');
  expect(next).toContain('# The delivery flow, authored by hand.');
  return next;
}

describe('authored multiline text field', () => {
  const cases: Array<{ name: string; value: string; block: boolean }> = [
    { name: 'nested list line', value: 'Run these steps:\n  - first nested item\n  - second nested item', block: true },
    { name: 'indented first line', value: '  indented first line\nplain second line', block: true },
    { name: 'blank line between lines', value: 'first paragraph\n\nsecond paragraph', block: true },
    { name: 'trailing space', value: 'line with a trailing space   \nnext line', block: true },
    { name: 'whitespace-only line', value: 'first\n   \nsecond', block: false },
    { name: 'tab', value: 'first\tsecond\nthird', block: false },
    { name: 'two trailing newlines', value: 'first line\n\n', block: false },
    { name: 'one trailing newline', value: 'first line\n', block: true },
    { name: 'CRLF document', value: 'first line\nsecond line', block: true },
    { name: 'single-line value', value: 'One line only.', block: true },
  ];

  it.each(cases)('round-trips $name and leaves every other authored character', ({ name, value, block }) => {
    const base = name === 'CRLF document' ? BASE.replace(/\n/g, '\r\n') : BASE;
    const next = withPrompt(value, base);
    if (name === 'single-line value') {
      expect(next).toContain('on_enter_prompt: One line only.');
      return;
    }
    if (block) {
      expect(next, name).toMatch(/on_enter_prompt: \|/);
      expect(next, name).not.toContain('on_enter_prompt: "');
    } else {
      expect(next, name).toContain('on_enter_prompt: "');
    }
    if (name === 'indented first line') expect(next).toContain('on_enter_prompt: |2');
    if (name === 'one trailing newline') expect(next).toContain('on_enter_prompt: |\n');
    if (name === 'CRLF document') {
      // The authored document keeps its CRLF line endings outside the written field.
      const authored = next.slice(0, next.indexOf('    on_enter_prompt:'));
      expect(authored).toBe(base.slice(0, base.length - '    label: B\r\n'.length) + '    label: B\r\n');
    }
  });
});

/** Twelve synthetic instructions shaped like real stage prompts: long prose, nested lists, and indented code. */
function syntheticInstructions(): string[] {
  const instructions: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    const indented = index < 6;
    const heading = 'Instruction ' + (index + 1) + ' for the workflow change.';
    const body = [
      heading,
      '',
      'Read the agreed artifacts and keep the existing routes stable while you work.',
      '',
      indented ? '  - Confirm the current stage and its outgoing routes.' : '- Confirm the current stage and its outgoing routes.',
      indented ? '    - Record the source of every command you rely on.' : '- Record the source of every command you rely on.',
      indented ? '      const observed = await tools.get_stage({ stage_id: "review" });' : 'const observed = await tools.get_stage({ stage_id: "review" });',
      '',
      'Report what you inspected and what still needs a decision from the owner.',
    ];
    while (body.join('\n').length < 4200) {
      body.push('', 'Keep the authored text exact, keep the unrelated stages untouched, and state each evidence item plainly with its source and the check that proves it.');
    }
    instructions.push(body.join('\n'));
  }
  return instructions;
}

describe('synthetic instruction fixture', () => {
  it('writes no multiline instruction quoted', () => {
    const instructions = syntheticInstructions();
    expect(instructions).toHaveLength(12);
    for (const instruction of instructions) expect(instruction.length).toBeGreaterThanOrEqual(4_000);
    const base = [
      'name: Fixture flow',
      'initial_column: stage-0',
      'columns:',
      ...instructions.flatMap((_, index) => [
        '  - id: stage-' + index,
        '    label: Stage ' + index,
      ]),
      '',
    ].join('\n');
    let text = base;
    for (const [index, instruction] of instructions.entries()) {
      text = updateStage({ text, stageId: 'stage-' + index, patch: { onEnterPrompt: instruction } }).text;
    }
    const parsed = parseWorkflow(text);
    for (const [index, instruction] of instructions.entries()) {
      expect(parsed.columns.find(column => column.id === 'stage-' + index)?.onEnterPrompt).toBe(instruction);
    }
    expect(text).not.toMatch(/on_enter_prompt: "/);
    expect((text.match(/on_enter_prompt: \|/g) ?? []).length).toBe(12);
  });
});
