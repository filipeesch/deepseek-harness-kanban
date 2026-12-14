import { describe, expect, it } from 'vitest';
import { parseWorkflow } from '../../src/domain/workflow.js';
import { stageRecipientAgent } from '../../src/domain/conversation-role.js';

const FLOW = [
  'name: Flow',
  'initial_column: backlog',
  'agents:',
  '  - id: principal',
  '    name: Principal Engineer',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '  - id: explore',
  '    label: Explore',
  '    agent: principal',
  '    on_enter_prompt: Diagnose it.',
  '',
].join('\n');

const workflow = parseWorkflow(FLOW);

describe('message recipient resolution', () => {
  it('follows the stage agent when the request names none', () => {
    expect(stageRecipientAgent(workflow, undefined, 'explore')).toBe('principal');
    expect(stageRecipientAgent(workflow, undefined, 'backlog')).toBeUndefined();
  });

  it('keeps an explicit agent as the recipient of any stage', () => {
    expect(stageRecipientAgent(workflow, 'principal', 'backlog')).toBe('principal');
    expect(stageRecipientAgent(workflow, 'reviewer', 'explore')).toBe('reviewer');
  });

  it('addresses the main conversation with the reserved main identity', () => {
    expect(stageRecipientAgent(workflow, 'main', 'explore')).toBeUndefined();
    expect(stageRecipientAgent(workflow, 'main', 'backlog')).toBeUndefined();
  });

  it('falls back to the main conversation for a stage the workflow does not define', () => {
    expect(stageRecipientAgent(workflow, undefined, 'missing')).toBeUndefined();
    expect(stageRecipientAgent(workflow, 'principal', 'missing')).toBe('principal');
  });
});
