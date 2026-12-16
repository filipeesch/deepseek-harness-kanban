import { agentFor } from '../domain/agents.js';
import { mainConversationId, stageRecipientAgent } from '../domain/conversation-role.js';
import { invariant } from '../shared/errors.js';
import type { TaskMessageDeliveryPort } from '../shared/ports.js';
import {
  buildSameTaskMessageSummary,
  buildSameTaskMessageText,
  buildStandaloneMessageSummary,
  buildStandaloneMessageText,
  buildTaskMessageSummary,
  buildTaskMessageText,
  taskMessageIdentity,
  type HeldMessageWrite,
  type TaskMessageDelivery,
  type TaskMessagePreparation,
  type TaskMessageResult,
} from '../shared/task-message.js';
import type { LocatedTaskView } from './hub-repository.js';
import { UNAVAILABLE_TASK_ACTIVITY, type TaskActivity, type TaskActivityScope } from '../domain/task-activity.js';

/** The host reads, preparation, and delivery one task message needs, injected by composition. */
export interface InterCardMessagingDeps {
  /** Read-only task views; the message paths read them across awaits and never mutate them. */
  locateBySession(sessionId: string): LocatedTaskView | undefined;
  locate(taskId: string): LocatedTaskView | undefined;
  /** Prepare a target task's main conversation, creating a worktree when the rules require one. */
  prepare(taskId: string, admit?: () => Promise<void>): Promise<TaskMessagePreparation>;
  /** Find a prior admission in the target's retained native conversations, including closed ones. */
  recordedDelivery?(sessionIds: readonly string[], requestId: string): Promise<string | undefined>;
  /** Write one message held for a later stage of the sending task. */
  hold(taskId: string, message: HeldMessageWrite): Promise<void>;
  /** The sending task's agent conversation, created with its preset and model when missing. */
  agentConversation(taskId: string, agent: string, admit?: () => Promise<void>): Promise<string>;
  /** Specialist preparation with the resource receipt, when composed by the host. */
  prepareAgent?(taskId: string, agent: string, admit?: () => Promise<void>): Promise<TaskMessagePreparation>;
  /** The open conversation the addressed specialist would run now; the exact final recipient. */
  currentAgentConversation?(taskId: string, agent: string): string | undefined;
  delivery: TaskMessageDeliveryPort;
  /** The target's activity at delivery; absent reports it as unavailable. */
  activity?(task: TaskActivityScope): Promise<TaskActivity>;
}

export interface SendTaskMessageInput {
  /** The calling native conversation: a task conversation, or a verified standalone one. */
  readonly senderSessionId: string;
  /**
   * The verified Hub of a standalone caller, absent when the caller is a task
   * conversation. Its presence is a host assertion, never a model-supplied value.
   */
  readonly standalone?: { readonly hubId: string; readonly hubName: string };
  /** The target task; omitted means the sending task. */
  readonly targetTaskId?: string;
  /** An agent of the target task; a reply to a specialist addresses it across tasks too. */
  readonly agent?: string;
  /** A stage of the sending task's workflow; holds the message until the task enters it. */
  readonly deliverAt?: string;
  readonly body: string;
  /** The model tool call identity, which makes delivery idempotent across retries. */
  readonly callId: string;
  /**
   * A host-owned final authorization check, run after preparation and immediately
   * before delivery. A false answer refuses without steering or delivering.
   */
  readonly reauthorize?: () => Promise<boolean>;
  /** Recheck the calling scope's live tool permission without yielding. */
  readonly assertToolAccess?: () => void;
  /** Verify mutable workspace and Hub affiliation at the synchronous delivery boundary. */
  readonly assertAffiliation?: () => void;
}

/**
 * The one policy for a task message: a task-owned sender, a non-empty body, the target
 * the call addresses, and at-most-once delivery through the injected port. A message
 * to another task keeps the cross-card contract; a message within the sending task may
 * address an agent conversation or a stage the host holds until the task enters it.
 */
export class InterCardMessaging {
  private readonly standaloneFlights = new Map<string, Promise<TaskMessageResult>>();
  private readonly standaloneReceipts = new Map<string, TaskMessageResult>();

  constructor(private readonly deps: InterCardMessagingDeps) {}

  /** The exact open specialist conversation selection would use now, not any stored role. */
  private currentAgentRecipient(taskId: string, agentId: string): string | undefined {
    const located = this.deps.locate(taskId);
    if (located === undefined || agentFor(located.board.workflow, agentId) === undefined) return undefined;
    if (this.deps.currentAgentConversation !== undefined) return this.deps.currentAgentConversation(taskId, agentId);
    return located.task.sessionIds.find(id => !located.task.closedSessionIds.includes(id) && located.task.sessionRoles?.[id]?.agent === agentId);
  }

  async send(input: SendTaskMessageInput): Promise<TaskMessageResult> {
    // Omitting the target is the one documented way to address the sending task; a
    // blank identifier is a mistake, and reading it as that omission would deliver to
    // the conversation the caller was trying to address beyond.
    invariant(input.targetTaskId === undefined || input.targetTaskId.trim().length > 0, 'INVALID_INPUT',
      'A task ID cannot be blank. Omit task_id to address the sending task.');
    const body = input.body.trim();
    invariant(body.length > 0, 'EMPTY_MESSAGE', 'A task message requires a non-empty body.');
    const sender = this.deps.locateBySession(input.senderSessionId);
    // A standalone chat has no sending card: it addresses an explicit task under the
    // host-verified Hub the tool layer resolved, and never invents a sender.
    if (sender === undefined) {
      invariant(input.standalone !== undefined, 'MISSING_TASK_CONTEXT', 'Task messages are available only inside a task conversation or an authorized standalone DSH chat.');
      const identity = taskMessageIdentity(input.senderSessionId, input.callId);
      const active = this.standaloneFlights.get(identity);
      if (active !== undefined) return active;
      const run = this.sendStandalone(input, input.standalone, body, identity);
      this.standaloneFlights.set(identity, run);
      try { return await run; }
      finally { this.standaloneFlights.delete(identity); }
    }
    const sameTask = input.targetTaskId === undefined || input.targetTaskId === sender.task.id;
    if (sameTask) return this.sendWithinTask(sender, input, body);

    invariant(input.deliverAt === undefined, 'CROSS_TASK_ADDRESS', 'A destination stage addresses the sending task only.');
    const target = this.deps.locate(input.targetTaskId!);
    invariant(target, 'TASK_NOT_FOUND', 'The target task does not exist.');
    invariant(target.hubId === sender.hubId, 'CROSS_HUB_MESSAGE', 'A task message must target a task in the same Hub.');
    // A reply to a specialist addresses the agent of the target task, so it reaches the
    // conversation that asked. A message that names no agent follows the conversation
    // that owns the target's current stage, so it never wakes a conversation that does
    // not own that stage; an explicit agent keeps its exact meaning.
    const targetAgent = input.agent === undefined ? undefined : agentFor(target.board.workflow, input.agent);
    invariant(input.agent === undefined || targetAgent !== undefined, 'AGENT_NOT_FOUND', 'The target workflow does not declare that agent.');
    const implicitRecipient = input.agent === undefined;
    const recipientAgentId = stageRecipientAgent(target.board.workflow, input.agent, target.task.columnId);
    const senderAgentId = sender.task.sessionRoles?.[input.senderSessionId]?.agent;
    const senderAgent = senderAgentId === undefined ? undefined : agentFor(sender.board.workflow, senderAgentId);
    const text = buildTaskMessageText({
      hubName: sender.hub.name,
      boardName: sender.board.name,
      taskTitle: sender.task.title,
      taskId: sender.task.id,
      ...(senderAgentId === undefined ? {} : { agent: senderAgentId }),
      ...(senderAgent === undefined ? {} : { agentName: senderAgent.name }),
    }, body);
    const summary = buildTaskMessageSummary(sender.task.title);
    const requestId = taskMessageIdentity(input.senderSessionId, input.callId);
    // The authoritative guards run inside the native delivery seam, after its own
    // resolve/dedupe awaits: the sender still owns its card, the target is still in the
    // same Hub, and the addressed conversation is still the open exact recipient.
    const verify = async (): Promise<void> => {
      const still = this.deps.locateBySession(input.senderSessionId);
      invariant(still !== undefined && still.task.id === sender.task.id && still.hubId === sender.hubId,
        'CONVERSATION_ACCESS_DENIED', 'The sending conversation lost its task before delivery; nothing was sent.');
    };
    const assertCurrent = (): void => {
      const currentTask = this.deps.locate(target.task.id);
      invariant(currentTask !== undefined && currentTask.hubId === sender.hubId,
        'CONVERSATION_ACCESS_DENIED', 'The target task left the Hub before delivery; nothing was sent.');
      invariant(currentTask.task.sessionIds.includes(sessionId) && !currentTask.task.closedSessionIds.includes(sessionId),
        'CONVERSATION_ACCESS_DENIED', 'The addressed conversation is no longer open in the target task; nothing was sent.');
      // An unaddressed send followed the stage that was current when its recipient
      // resolved: a stage that moved on must fail instead of waking the conversation
      // that ran the stage it no longer owns.
      invariant(!implicitRecipient || stageRecipientAgent(currentTask.board.workflow, undefined, currentTask.task.columnId) === recipientAgentId,
        'CONVERSATION_ACCESS_DENIED', 'The target stage changed before delivery; nothing was sent.');
      const stillRecipient = recipientAgentId === undefined
        ? mainConversationId(currentTask.task) === sessionId
        : this.currentAgentRecipient(target.task.id, recipientAgentId) === sessionId;
      invariant(stillRecipient, 'CONVERSATION_ACCESS_DENIED', 'The target recipient changed before delivery; nothing was sent.');
    };
    const delivery: TaskMessageDelivery = { requestId, senderSessionId: input.senderSessionId, senderTaskId: sender.task.id, senderKind: 'card', ...(senderAgentId === undefined ? {} : { senderAgent: senderAgentId }), text, summary, verify, assertCurrent };

    // Prepare the addressed conversation of the target task, then re-read the target
    // so the receipt reports the conversation and stage it actually reached.
    const prepared = recipientAgentId === undefined
      ? (mainConversationId(target.task) === undefined ? await this.deps.prepare(target.task.id) : undefined)
      : await this.deps.prepareAgent?.(target.task.id, recipientAgentId);
    const sessionId = recipientAgentId === undefined
      ? mainConversationId(this.deps.locate(target.task.id)!.task) ?? prepared!.sessionId
      : prepared?.sessionId ?? await this.deps.agentConversation(target.task.id, recipientAgentId);
    const current = this.deps.locate(target.task.id);
    invariant(current, 'TASK_NOT_FOUND', 'The target task no longer exists.');
    await this.deps.delivery.deliver(sessionId, delivery);
    const deliveredActivity = await this.activityOf(current.task);
    return {
      delivered: true,
      requestId,
      senderTaskId: sender.task.id,
      target: { taskId: current.task.id, title: current.task.title, sessionId, columnId: current.task.columnId, activity: deliveredActivity },
      createdConversation: prepared?.createdConversation === true && prepared.sessionId === sessionId,
      ...(prepared?.createdWorktree === undefined ? {} : { createdWorktree: prepared.createdWorktree }),
    };
  }

  /** A message from a verified standalone chat: explicit target, same Hub, no stage address. */
  private async sendStandalone(
    input: SendTaskMessageInput,
    standalone: { readonly hubId: string; readonly hubName: string },
    body: string,
    requestId: string,
  ): Promise<TaskMessageResult> {
    invariant(input.targetTaskId !== undefined, 'STANDALONE_TARGET_REQUIRED', 'A standalone DSH chat must name an explicit target task; omitting it addresses a sending task that this chat does not have.');
    invariant(input.deliverAt === undefined, 'STANDALONE_STAGE_ADDRESS', 'A standalone DSH chat cannot hold a message for a later stage; that address belongs to the sending task.');
    const target = this.deps.locate(input.targetTaskId);
    invariant(target, 'TASK_NOT_FOUND', 'The target task does not exist.');
    invariant(target.hubId === standalone.hubId, 'CROSS_HUB_MESSAGE', 'A task message must target a task in the same Hub.');
    const targetAgent = input.agent === undefined ? undefined : agentFor(target.board.workflow, input.agent);
    invariant(input.agent === undefined || targetAgent !== undefined, 'AGENT_NOT_FOUND', 'The target workflow does not declare that agent.');
    // The default recipient follows the target's current stage, exactly as a card send does.
    const implicitRecipient = input.agent === undefined;
    const recipientAgentId = stageRecipientAgent(target.board.workflow, input.agent, target.task.columnId);
    const text = buildStandaloneMessageText({ hubName: standalone.hubName, sessionId: input.senderSessionId }, body);
    const summary = buildStandaloneMessageSummary();
    const checkAuthority = async (): Promise<void> => {
      if (input.reauthorize !== undefined) {
        invariant(await input.reauthorize(), 'CONVERSATION_ACCESS_DENIED', 'The caller is no longer authorized for this target; nothing was sent.');
      }
      input.assertToolAccess?.();
      input.assertAffiliation?.();
      invariant(this.deps.locateBySession(input.senderSessionId) === undefined && this.deps.locate(target.task.id)?.hubId === standalone.hubId,
        'CONVERSATION_ACCESS_DENIED', 'The sender or target scope changed; nothing was sent.');
    };
    await checkAuthority();
    const receipt = this.standaloneReceipts.get(requestId);
    if (receipt !== undefined) {
      invariant(receipt.target.taskId === target.task.id, 'MESSAGE_IDENTITY_CONFLICT', 'This call already addressed a different task.');
      const { createdWorktree: _createdWorktree, ...previousReceipt } = receipt;
      return { ...previousReceipt, createdConversation: false };
    }
    const previous = await this.deps.recordedDelivery?.(target.task.sessionIds, requestId);
    if (previous !== undefined) {
      await checkAuthority();
      return this.standaloneResult(target, previous, requestId);
    }
    // Authorize each preparation effect independently. An already authorized native
    // operation may finish after revocation, but it never grants authority for the
    // next effect, including the final steer after native resolution and dedupe.
    const admit = checkAuthority;
    const verify = checkAuthority;
    const assertCurrent = (sessionId: string): void => {
      input.assertToolAccess?.();
      input.assertAffiliation?.();
      invariant(this.deps.locateBySession(input.senderSessionId) === undefined,
        'CONVERSATION_ACCESS_DENIED', 'The sender no longer belongs to a standalone chat; nothing was sent.');
      const live = this.deps.locate(target.task.id);
      invariant(live !== undefined && live.hubId === standalone.hubId, 'CONVERSATION_ACCESS_DENIED', 'The target task left the Hub before delivery; nothing was sent.');
      invariant(live.task.sessionIds.includes(sessionId) && !live.task.closedSessionIds.includes(sessionId), 'CONVERSATION_ACCESS_DENIED', 'The addressed conversation is no longer open in the target task; nothing was sent.');
      invariant(!implicitRecipient || stageRecipientAgent(live.board.workflow, undefined, live.task.columnId) === recipientAgentId,
        'CONVERSATION_ACCESS_DENIED', 'The target stage changed before delivery; nothing was sent.');
      const recipient = recipientAgentId === undefined
        ? mainConversationId(live.task) === sessionId
        : this.currentAgentRecipient(target.task.id, recipientAgentId) === sessionId;
      invariant(recipient, 'CONVERSATION_ACCESS_DENIED', 'The target recipient changed before delivery; nothing was sent.');
    };
    const prepared = recipientAgentId === undefined
      ? (mainConversationId(target.task) === undefined ? await this.deps.prepare(target.task.id, admit) : undefined)
      : await this.deps.prepareAgent?.(target.task.id, recipientAgentId, admit);
    const sessionId = recipientAgentId === undefined
      ? mainConversationId(this.deps.locate(target.task.id)?.task ?? target.task) ?? prepared?.sessionId
      : prepared?.sessionId ?? await this.deps.agentConversation(target.task.id, recipientAgentId, admit);
    invariant(sessionId, 'CONVERSATION_UNAVAILABLE', 'The target conversation is no longer available.');
    const delivery: TaskMessageDelivery = { requestId, senderSessionId: input.senderSessionId, senderKind: 'standalone', text, summary, verify, assertCurrent: () => assertCurrent(sessionId) };
    const current = this.deps.locate(target.task.id);
    invariant(current, 'TASK_NOT_FOUND', 'The target task no longer exists.');
    await this.deps.delivery.deliver(sessionId, delivery);
    const result = await this.standaloneResult(current, sessionId, requestId, prepared);
    this.standaloneReceipts.set(requestId, result);
    if (this.standaloneReceipts.size > 1024) this.standaloneReceipts.delete(this.standaloneReceipts.keys().next().value!);
    return result;
  }

  private async standaloneResult(current: LocatedTaskView, sessionId: string, requestId: string, prepared?: TaskMessagePreparation): Promise<TaskMessageResult> {
    return {
      delivered: true,
      requestId,
      target: { taskId: current.task.id, title: current.task.title, sessionId, columnId: current.task.columnId, activity: await this.activityOf(current.task) },
      createdConversation: prepared?.createdConversation === true && prepared.sessionId === sessionId,
      ...(prepared?.createdWorktree === undefined ? {} : { createdWorktree: prepared.createdWorktree }),
    };
  }

  /** A message within the sending task: an agent conversation, the main one, or a held stage. */
  private async sendWithinTask(sender: LocatedTaskView, input: SendTaskMessageInput, body: string): Promise<TaskMessageResult> {
    const workflow = sender.board.workflow;
    const agent = input.agent === undefined ? undefined : agentFor(workflow, input.agent);
    invariant(input.agent === undefined || agent !== undefined, 'AGENT_NOT_FOUND', 'The workflow does not declare that agent.');
    const stage = input.deliverAt === undefined ? undefined : workflow.columns.find(column => column.id === input.deliverAt);
    invariant(input.deliverAt === undefined || stage !== undefined, 'STAGE_NOT_FOUND', 'The workflow does not define that stage.');
    // An explicit agent keeps its exact meaning; a message that names none follows the
    // stage it is for: the destination stage when the host holds it, the current stage now.
    const recipientAgentId = stageRecipientAgent(workflow, input.agent, stage?.id ?? sender.task.columnId);
    const senderAgentId = sender.task.sessionRoles?.[input.senderSessionId]?.agent;
    const senderAgent = senderAgentId === undefined ? undefined : agentFor(workflow, senderAgentId);
    const stageName = workflow.columns.find(column => column.id === sender.task.columnId)?.name ?? sender.task.columnId;
    const text = buildSameTaskMessageText({
      ...(senderAgentId === undefined ? {} : { agent: senderAgentId }),
      ...(senderAgent === undefined ? {} : { agentName: senderAgent.name }),
      stageName,
    }, body);
    const summary = buildSameTaskMessageSummary(senderAgent?.name);
    const requestId = taskMessageIdentity(input.senderSessionId, input.callId);
    const heldActivity = await this.activityOf(sender.task);
    const target = { taskId: sender.task.id, title: sender.task.title, columnId: sender.task.columnId, activity: heldActivity };

    if (stage !== undefined) {
      await this.deps.hold(sender.task.id, {
        id: requestId,
        fromSessionId: input.senderSessionId,
        ...(recipientAgentId === undefined ? {} : { agent: recipientAgentId }),
        columnId: stage.id,
        body,
        at: new Date().toISOString(),
      });
      return { delivered: false, held: { columnId: stage.id }, requestId, senderTaskId: sender.task.id, target, createdConversation: false };
    }
    // A message to the main conversation creates it through the same preparation as
    // any other message, so the receipt reports the conversation and worktree it made.
    const prepared = recipientAgentId === undefined
      ? (mainConversationId(sender.task) === undefined ? await this.deps.prepare(sender.task.id) : undefined)
      : await this.deps.prepareAgent?.(sender.task.id, recipientAgentId);
    const sessionId = recipientAgentId === undefined
      ? mainConversationId(this.deps.locate(sender.task.id)!.task) ?? prepared!.sessionId
      : prepared?.sessionId ?? await this.deps.agentConversation(sender.task.id, recipientAgentId);
    const current = this.deps.locate(sender.task.id);
    invariant(current, 'TASK_NOT_FOUND', 'The task no longer exists.');
    // An unaddressed send resolves its recipient from the current stage, so it runs the
    // same authority checks at the delivery boundary as the other two paths: the sending
    // conversation still belongs to the task, the addressed conversation is still open,
    // and the stage still resolves to the recipient that was prepared. An explicit agent
    // and a held message keep their existing shape.
    const implicitRecipient = input.agent === undefined;
    const verify = implicitRecipient
      ? async (): Promise<void> => {
          const still = this.deps.locateBySession(input.senderSessionId);
          invariant(still !== undefined && still.task.id === sender.task.id,
            'CONVERSATION_ACCESS_DENIED', 'The sending conversation lost its task before delivery; nothing was sent.');
        }
      : undefined;
    const assertCurrent = implicitRecipient
      ? (): void => {
          const latest = this.deps.locate(sender.task.id);
          invariant(latest !== undefined, 'TASK_NOT_FOUND', 'The task no longer exists; nothing was sent.');
          invariant(latest.task.sessionIds.includes(sessionId) && !latest.task.closedSessionIds.includes(sessionId),
            'CONVERSATION_ACCESS_DENIED', 'The addressed conversation is no longer open in the task; nothing was sent.');
          invariant(stageRecipientAgent(latest.board.workflow, undefined, latest.task.columnId) === recipientAgentId,
            'CONVERSATION_ACCESS_DENIED', 'The stage changed before delivery; nothing was sent.');
          const stillRecipient = recipientAgentId === undefined
            ? mainConversationId(latest.task) === sessionId
            : this.currentAgentRecipient(latest.task.id, recipientAgentId) === sessionId;
          invariant(stillRecipient, 'CONVERSATION_ACCESS_DENIED', 'The recipient changed before delivery; nothing was sent.');
        }
      : undefined;
    const delivery: TaskMessageDelivery = {
      requestId, senderSessionId: input.senderSessionId, senderTaskId: sender.task.id, senderKind: 'card',
      ...(senderAgentId === undefined ? {} : { senderAgent: senderAgentId }), text, summary,
      ...(verify === undefined ? {} : { verify }),
      ...(assertCurrent === undefined ? {} : { assertCurrent }),
    };
    await this.deps.delivery.deliver(sessionId, delivery);
    const activity = await this.activityOf(current.task);
    return {
      delivered: true,
      requestId,
      senderTaskId: sender.task.id,
      target: { taskId: current.task.id, title: current.task.title, sessionId, columnId: current.task.columnId, activity },
      createdConversation: prepared?.createdConversation === true && prepared.sessionId === sessionId,
      ...(prepared?.createdWorktree === undefined ? {} : { createdWorktree: prepared.createdWorktree }),
    };
  }

  private async activityOf(task: TaskActivityScope): Promise<TaskActivity> {
    if (this.deps.activity === undefined) return UNAVAILABLE_TASK_ACTIVITY;
    try { return await this.deps.activity(task); }
    catch { return UNAVAILABLE_TASK_ACTIVITY; }
  }
}
