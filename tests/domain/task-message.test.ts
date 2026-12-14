import { describe, expect, it } from 'vitest';
import { buildSameTaskMessageText, buildStandaloneMessageText, buildTaskMessageSummary, buildTaskMessageText, taskMessageIdentity } from '../../src/shared/task-message.js';

const sender = {
  hubName: 'Product Hub',
  boardName: 'Delivery',
  taskTitle: 'Prepare release',
  taskId: 'task-1',
};

describe('task message composition', () => {
  it('names the sending Hub, board, title, identifier, and the reply route', () => {
    const text = buildTaskMessageText(sender, 'Ship it.');
    expect(text).toContain('Prepare release');
    expect(text).toContain('task-1');
    expect(text).toContain('Product Hub');
    expect(text).toContain('Delivery');
    expect(text).toContain('send_task_message');
    expect(text.endsWith('Ship it.')).toBe(true);
  });

  it('keeps the body after the sender header without rewriting it', () => {
    const body = 'Line one.\nLine two.';
    expect(buildTaskMessageText(sender, body)).toContain(body);
  });

  it('names agent "main" as the reply handle when the sender has no agent record', () => {
    const text = buildTaskMessageText(sender, 'Ship it.');
    expect(text).toContain('send_task_message with task_id "task-1" and agent "main"');
  });

  it('names the sending agent as the reply handle across tasks', () => {
    const text = buildTaskMessageText({ ...sender, agent: 'designer', agentName: 'UX Design' }, 'Ship it.');
    expect(text).toContain('send_task_message with task_id "task-1" and agent "designer"');
  });

  it('names agent "main" as the reply handle of a same-task message from the main conversation', () => {
    const text = buildSameTaskMessageText({ stageName: 'Explore' }, 'Continue.');
    expect(text).toContain('the main conversation of this task during the Explore stage');
    expect(text).toContain('send_task_message with agent "main"');
  });

  it('names the sending agent as the reply handle of a same-task message', () => {
    const text = buildSameTaskMessageText({ agent: 'designer', agentName: 'UX Design', stageName: 'Design' }, 'Continue.');
    expect(text).toContain('the UX Design conversation of this task during the Design stage');
    expect(text).toContain('send_task_message with agent "designer"');
  });

  it('leaves a standalone message without a reply handle', () => {
    const text = buildStandaloneMessageText({ hubName: 'Product Hub', sessionId: 'session-1' }, 'Hello.');
    expect(text).toContain('no task to reply to');
    expect(text).not.toContain('send_task_message');
  });

  it('names the sending task in the collapsed summary', () => {
    expect(buildTaskMessageSummary('Prepare release')).toBe('Task message from Prepare release');
  });

  it('derives a stable identity from the sending conversation and the call', () => {
    const first = taskMessageIdentity('session-1', 'call-1');
    expect(first).toBe(taskMessageIdentity('session-1', 'call-1'));
    expect(first).not.toBe(taskMessageIdentity('session-1', 'call-2'));
    expect(first).not.toBe(taskMessageIdentity('session-2', 'call-1'));
  });
});
