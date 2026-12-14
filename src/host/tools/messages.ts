import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { invariant } from '../../shared/errors.js';
import type { InterCardMessaging } from '../inter-card-messaging.js';
import { normal, text } from './support.js';

/** The host-verified authorization a standalone DSH chat needs before it messages a task. */
export interface StandaloneMessageAccess {
  /** Whether this native conversation belongs to a card; a card sender uses its own path. */
  hasTask(sessionId: string): boolean;
  /** The currently executable definition in the calling agent's scope, not the global registry. */
  executable(agent: NonNullable<ToolRunContext['agent']>): ToolDefinition | undefined;
  /** The caller’s live workspace affiliation, read without yielding. */
  currentHub(callerSessionId: string, targetTaskId: string): string | undefined;
  /** The verified Hub of a standalone caller for one explicit target, or undefined. */
  authorize(callerSessionId: string, targetTaskId: string): Promise<{ readonly hubId: string; readonly hubName: string } | undefined>;
}

export function messageTools(messaging: InterCardMessaging, standalone?: StandaloneMessageAccess): ToolDefinition[] {
  const definition: ToolDefinition = normal('send_task_message',
      'Send one message from this conversation: to another task in the same Hub, to another conversation of this task, or — from an authorized standalone DSH chat — to an explicitly named task. Use it when the user explicitly requests the message, or when this conversation\'s stage instruction explicitly directs it; never message for unsolicited progress tracking. Omit task_id to address this task: its current stage owner by default, the main conversation with agent "main", an agent conversation with agent, and a stage with deliver_at. A message with deliver_at is held for the conversation that will own that stage, and delivered when the task first enters it, together with that stage\'s instruction when the destination conversation is the same, so it reports the work of a finished stage without racing the next one; a message without it is delivered now. Name another task of the same Hub with task_id; agent then addresses that task\'s conversation of that agent, deliver_at is refused, and the message is delivered now. A standalone DSH chat has no sending task: it must name task_id explicitly, cannot use deliver_at, and reaches only a task in the Hub its own native workspace is verified in; a task or session ID is not a permission grant. The result and the transcript identify the actual sender: a card conversation or a standalone DSH agent conversation, which has no task to reply to. An explicitly blank task_id is refused instead of addressing this task, and an empty body is refused. To request a stage transition, read the target\'s targets with list_allowed_transitions first, then name the destination stage identifier and the reason in the body; the target\'s own stage conditions decide whether it declares, and this call neither validates nor moves anything. When the user or the directing stage instruction asks for a reply, or when you need the transition outcome, ask for it explicitly in the message body. A reply is allowed only when the received message asks for one, or when the user in this conversation asks you to reply; a reply names the sending task and, when the message came from an agent conversation, that agent. Never invent a reply request, and never invent a task to reply to a standalone sender.',
      {
        task_id: text('Target task ID. Omit it to address this task inside a task conversation, which reaches the conversation that owns its current stage; an explicitly blank ID is refused rather than treated as that omission. A different task must belong to the same Hub, and it may then be addressed together with agent but never with deliver_at. A standalone DSH chat must supply it explicitly.'),
        agent: text('Agent identifier, resolved from the target task\'s workflow. It names an agent conversation of this task, or of another task of the same Hub, which is how a reply reaches a specialist; the reserved `main` addresses the main conversation whatever stage the task is in. An agent the workflow does not declare is refused. Without it the message follows the conversation that owns the target\'s current stage.'),
        deliver_at: text('Stage identifier of this task, which must be the addressee. The host holds the message and delivers it when the task first enters that stage; with another task it is refused, and a standalone sender is refused it too.'),
        message: text('Message body. Required and nonblank. Include an explicit reply request only when the user, the stage instruction that directed the message, or the need for the transition outcome requires one.', true),
      },
      async (args, exec) => {
        invariant(exec.agent, 'MISSING_SESSION', 'Sending a task message requires an owning native conversation.');
        const agent = exec.agent;
        const senderSessionId = String(agent.id);
        const assertToolAccess = (): void => {
          exec.signal.throwIfAborted();
          invariant(standalone?.executable(agent) === definition, 'CONVERSATION_ACCESS_DENIED',
            'This standalone conversation no longer has permission to send task messages.');
        };
        // Authorization runs before the service prepares, creates, or messages anything.
        let verified: { readonly hubId: string; readonly hubName: string } | undefined;
        if (standalone !== undefined && !standalone.hasTask(senderSessionId)) {
          invariant(args.task_id !== undefined && args.task_id.trim().length > 0, 'STANDALONE_TARGET_REQUIRED',
            'A standalone DSH chat must name an explicit target task; it has no sending task to address by omission.');
          invariant(args.deliver_at === undefined, 'STANDALONE_STAGE_ADDRESS',
            'A standalone DSH chat cannot hold a message for a later stage; that address belongs to the sending task.');
          assertToolAccess();
          const authorized = await standalone.authorize(senderSessionId, args.task_id.trim());
          assertToolAccess();
          invariant(authorized !== undefined, 'CONVERSATION_ACCESS_DENIED',
            'The target task is not available under this conversation\'s authorization: a standalone DSH chat reaches only a task in the Hub its native workspace is verified in. Knowing the task ID is not a grant.');
          verified = authorized;
        }
        return messaging.send({
          senderSessionId,
          ...(args.task_id === undefined ? {} : { targetTaskId: args.task_id }),
          ...(args.agent === undefined ? {} : { agent: args.agent }),
          ...(args.deliver_at === undefined ? {} : { deliverAt: args.deliver_at }),
          ...(verified === undefined ? {} : { standalone: verified }),
          ...(verified === undefined ? {} : {
            assertToolAccess,
            assertAffiliation: () => {
              invariant(standalone!.currentHub(senderSessionId, args.task_id!.trim()) === verified!.hubId,
                'CONVERSATION_ACCESS_DENIED', 'This standalone conversation no longer has access to the target Hub.');
            },
            reauthorize: async () => {
              assertToolAccess();
              const current = await standalone!.authorize(senderSessionId, args.task_id!.trim());
              return current?.hubId === verified!.hubId;
            },
          }),
          body: args.message,
          callId: String(exec.callId),
        });
      });
  return [definition];
}
