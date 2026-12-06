import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { json } from '../../shared/json.js';
import { invariant } from '../../shared/errors.js';
import { KanbanError } from '../../shared/errors.js';
import { validateQuestionPage } from '../../questions/validation.js';
import type { OpenQuestionRevision } from '../../questions/index.js';
import { questionIdForCall } from '../../shared/question-revision.js';

/** Model-facing guidance: send every page the round needs, then end the turn so the user can submit. */
const QUESTION_TOOL_DESCRIPTION='Add ONE structured question page to this conversation round, or revise one the person asked you to revise. Call this once per page, sending every page the round needs in this turn. ALWAYS end your turn after finishing all pages of the round: the user cannot submit until the turn ends, and continuing to write keeps Submit unavailable. This tool returns immediately; the user\'s reply arrives as one ordinary message in your next turn. Each page is a self-contained question the user can answer without the other pages: never announce, preview, or summarize the pages that follow, and never use a page to ask whether you may ask your questions. The form already shows the round\'s progress. Put the explanation in that page\'s context: say what is being decided, why the answer matters, and the constraints or trade-offs that shape it, so the page can be answered without the rest of the conversation. Keep the question itself direct; context is optional, but a page must still stand alone when it is omitted. Never ask again a question the conversation already settled, unless the user asks to revisit it. The form is optional UX: users can dismiss the round from the footer and answer normally in chat; dismissal sends no chat message and persists across reload/replay. Never create decision records. Choices belong in options, not embedded in question text; freetext omits options. A recommendation must match an option title. Every successful call returns that question\'s stable ID. When the person requests a revision of a page, call this with that page\'s question_id and the revised content: the call replaces that page in place, keeping its position, round, and draft key. A call with a question_id is accepted only in response to an eligible open revision request; outside one the tool refuses it, and it never adds a new page. A dependent question of the same round must be revised with its own question_id, and only because it genuinely depends on the requested change. Put the revised explanation in that question\'s context field, not in a chat answer. A call with a question_id is never a new page.';

/** The per-call result repeats only the short rule so it cannot dilute the turn-ending instruction. */
const QUESTION_TOOL_RESULT='ALWAYS end your turn after finishing all pages or revisions.';

/** The revision requests a replacement call may answer, read from the live projection. */
export interface QuestionRevisionTargets {
  /** The revision requests a replacement may answer right now, for one conversation. */
  open(sessionId: string): readonly OpenQuestionRevision[] | Promise<readonly OpenQuestionRevision[]>;
  /** The canonical turn that owns one tool call, or undefined when it is not yet recorded. */
  callTurn?(sessionId: string, callId: string): number | undefined | Promise<number | undefined>;
}

function resultText(questionId: string): string {
  return 'Question ID: ' + questionId + '. ' + QUESTION_TOOL_RESULT;
}

export function questionTools(targets: QuestionRevisionTargets): ToolDefinition[] {
  return [
    defineTool({name:'decision_request',description:QUESTION_TOOL_DESCRIPTION,parameters:{question:{type:'string',required:true},type:{type:'string',enum:['exclusive','non_exclusive','freetext'],required:true},context:{type:'string'},weight:{type:'string',enum:['critical','medium','easy']},model_lean:{type:'string'},model_lean_reason:{type:'string'},answers_affect_followup:{type:'boolean'},question_id:{type:'string'},options:{type:'array',items:{type:'object',additionalProperties:false,properties:{title:{type:'string',required:true},description:{type:'string',required:true}}}}},output:{schema:{type:'json'},render:(_args,value)=>{const id=typeof value==='object'&&value!==null&&!Array.isArray(value)?(value as {question_id?:unknown}).question_id:undefined;return [{type:'text',text:resultText(typeof id==='string'?id:'')}];},presentationMeta:(_args,value)=>value},isConcurrencySafe:()=>false,execute:async(args,exec)=>{
      invariant(exec.agent,'MISSING_SESSION','Question pages require an owning native conversation.');
      exec.signal.throwIfAborted();
      const page=validateQuestionPage(args);
      const sessionId=exec.agent.id;
      const supplied=(args as {question_id?:unknown}).question_id;
      if(supplied===undefined){
        const questionId=questionIdForCall(exec.callId);
        return json({kind:'kanban.question-page',version:1,page,question_id:questionId});
      }
      if(typeof supplied!=='string'||supplied.trim()==='')throw new KanbanError('INVALID_QUESTION_ID','question_id must be a non-empty question ID.');
      const target=supplied.trim();
      // Only a page of a round with an open revision request can be replaced, and only
      // for the response turn that request started. A late, unrelated, or cross-round
      // call changes nothing and creates nothing.
      const open=await targets.open(sessionId);
      const match=open.find(request=>request.questionIds.includes(target));
      if(match===undefined)throw new KanbanError('QUESTION_REVISION_NOT_ELIGIBLE','That question cannot be revised right now: it has no open revision request. A question ID replaces an existing page only in response to an eligible revision request; omit question_id to ask a new question.');
      // Only the execution that consumes the request prompt may replace its pages. Refuse
      // until both identities are known: an unconsumed request has no response turn, and a
      // call whose native ownership cannot be proven must not claim a revision it cannot
      // publish.
      if(match.responseTurn===undefined)throw new KanbanError('QUESTION_REVISION_NOT_ELIGIBLE','That revision request has not been delivered yet. Replace the page only in the turn that consumes the request.');
      const turn=await targets.callTurn?.(sessionId,exec.callId);
      if(turn===undefined)throw new KanbanError('QUESTION_REVISION_NOT_ELIGIBLE','The calling execution could not be bound to the revision request. Replace the page only from the execution handling it.');
      if(turn!==match.responseTurn)throw new KanbanError('QUESTION_REVISION_NOT_ELIGIBLE','This revision request belongs to another turn. Replace its pages only in the response to the request itself.');
      return json({kind:'kanban.question-page',version:1,page,question_id:target,replaces:target});
    }}),
  ];
}
