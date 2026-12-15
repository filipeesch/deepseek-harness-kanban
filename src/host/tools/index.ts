import type { Context } from '@deepseek-ai/cordis';
import type { ToolActivationContext, ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { KanbanApp } from '../app.js';
import type { BoardAdministration } from '../board-administration.js';
import { KanbanError } from '../../shared/errors.js';
import type { TaskActivitySource } from '../../domain/task-activity.js';
import { discoveryTools } from './discovery.js';
import { cardTools } from './cards.js';
import { cardDeletionTools } from './deletion.js';
import { noteTools } from './notes.js';
import { boardTools } from './boards.js';
import { questionTools } from './questions.js';
import { transitionTools } from './transitions.js';
import { autoModeTools } from './auto-mode.js';
import { teamFileTools } from './team-files.js';
import { messageTools, type StandaloneMessageAccess } from './messages.js';
import { conversationReadTools, type ConversationTranscriptPorts } from './conversation.js';
import { authoringTools } from './authoring.js';
import { agentTools } from './agents.js';
import { batchTools } from './batch.js';
import { scriptedTools } from './scripted.js';
import { validationTools } from './validation.js';
import { sharingTools } from './sharing.js';
import { revisionTools } from './revisions.js';
import { insightsTools } from './insights.js';
import { planTools } from './plan-files.js';
import { coordinationPlanTools } from './coordination-plans.js';
import type { BoardRevisions } from '../revisions.js';
import type { WorkflowImagePort } from '../workflow-image.js';
import type { Rasterizer } from '../rasterizer.js';
import type { InterCardMessaging } from '../inter-card-messaging.js';
import type { PlanFilePort } from '../../shared/ports.js';
import type { CoordinationPlans } from '../coordination.js';

/** The optional services the product tools need; absent keeps the core tool surface. */
export interface ProductToolExtras {
 readonly revisions?:BoardRevisions;
 readonly images?:WorkflowImagePort;
 readonly rasterizer?:Rasterizer;
 /** The native activity source a card read reports; absent falls back to the app's own facts. */
 readonly activity?:TaskActivitySource;
 /** The confined plan-file port; absent withholds the plan tools from every agent. */
 readonly plans?:PlanFilePort;
 /** The Coordination Plan service; absent withholds the plan tools from every agent. */
 readonly coordinationPlans?:CoordinationPlans;
 /** Read the directory a conversation was created in; the plan authority anchors there. */
 readonly sessionOrigin?:(session:unknown)=>string|undefined;
 /** The authorized passive transcript read; absent withholds the tool from every agent. */
 readonly conversations?:ConversationTranscriptPorts;
 /** The verified standalone send path; absent keeps messaging inside task conversations. */
 readonly standaloneMessages?:StandaloneMessageAccess;
 /** Read a session parent, so a delegated child resolves the task that owns it. */
 readonly sessionParent?:(session:unknown)=>string|undefined;
 /** Whether a session runs on the project planner preset; absent refuses planner-only intents. */
 readonly isProjectPlanner?:(session:unknown)=>boolean;
}
export function productToolDefinitions(app:KanbanApp,boards:BoardAdministration=app.boards,messaging?:InterCardMessaging,extras:ProductToolExtras={}):ToolDefinition[]{
 return [
  ...discoveryTools(app,boards),
  ...cardTools(app,extras.activity,extras.isProjectPlanner),
  ...cardDeletionTools(app),
  ...noteTools(app),
  ...boardTools(app,boards),
  ...authoringTools(app,boards),
  ...agentTools(app,boards),
  ...batchTools(app,boards),
  ...scriptedTools(app),
  ...validationTools(),
  ...sharingTools(app),
  ...revisionTools(app,extras.revisions,boards),
  ...insightsTools(app,extras.rasterizer,extras.images),
  ...transitionTools(app),
  ...autoModeTools(app),
  ...teamFileTools(app),
  ...(extras.conversations===undefined?[]:conversationReadTools(extras.conversations)),
  ...(messaging===undefined?[]:messageTools(messaging,extras.standaloneMessages)),
  ...(extras.plans===undefined?[]:planTools({source:app,plans:extras.plans,origin:extras.sessionOrigin??(()=>undefined),parentOf:extras.sessionParent??(()=>undefined)})),
  ...(extras.coordinationPlans===undefined?[]:coordinationPlanTools({coordinationPlans:extras.coordinationPlans,taskOfSession:sessionId=>app.locator.bySession(sessionId)?.task.id})),
  // A replacement is accepted only for a page whose round is waiting for the agent to
  // revise it, so the tool reads the live conversation projection instead of trusting
  // the caller's question identity.
  ...questionTools({ open: sessionId => app.openQuestionRevisions(sessionId), callTurn: (sessionId, callId) => app.questionCallTurn(sessionId, callId) }),
 ];
}

/** The preset that owns the workflow-design tools. */
export const WORKFLOW_ARCHITECT_PRESET='kanban-workflow-architect';

/** The preset that owns the plan-file tools. */
export const PROJECT_PLANNER_PRESET='kanban-project-planner';

/** The tools only the workflow architect sees; every other agent never receives them. */
export const WORKFLOW_DESIGN_TOOLS:readonly string[]=[
 'get_board_yaml','get_stage','set_stage_prompt','set_stage_routes','set_stage_script','set_stage_decision','set_layout','add_stage','remove_stage','set_agent','remove_agent','set_stage_agent','preview_workflow_batch','apply_workflow_batch','get_script_execution','test_script','validate_workflow','diff_published_board',
 'get_route_stats','render_workflow_diagram','layout_metrics','list_board_revisions','diff_board_revisions','revert_board',
];

/** The tools only the project planner sees; every other agent never receives them. */
export const PLAN_TOOLS:readonly string[]=['write_plan','patch_plan'];

/** The Coordination Plan tools the project planner owns; every other role never receives them. */
export const COORDINATION_PLAN_TOOLS:readonly string[]=['create_coordination_plan','list_coordination_plans','get_coordination_plan','validate_coordination_plan','patch_coordination_plan','start_coordination_plan','stop_coordination_plan'];

/**
 * The step-time gate for a preset's tools. The preset projection is the only
 * authority; an unavailable projection withholds the tools instead of widening
 * access, because a missing answer is not a permission. One factory serves every
 * preset-scoped tool set, so a second role cannot inherit a gate that forgot
 * that rule.
 */
interface PresetRoster {
 presetForSession?(session:unknown):string|null;
 stateOf?(session:unknown):string|null;
}
/**
 * The preset one session runs on, read without widening: a missing projection or a
 * throwing read answers "not this preset" rather than guessing.
 */
function presetPredicate(ctx:Context,presetId:string):(session:unknown)=>boolean{
 return session=>{
  try{
   const presets=ctx.get('agentPresets') as PresetRoster|undefined;
   const read=presets?.presetForSession??presets?.stateOf;
   if(presets===undefined||typeof read!=='function')return false;
   return read.call(presets,session)===presetId;
  }catch{return false;}
 };
}
export function presetGate(ctx:Context,presetId:string):(context:ToolActivationContext)=>boolean{
 const matches=presetPredicate(ctx,presetId);
 return ({agent})=>matches(agent.session);
}

/** The step-time gate for the workflow-design tools. */
export function workflowArchitectGate(ctx:Context):(context:ToolActivationContext)=>boolean{
 return presetGate(ctx,WORKFLOW_ARCHITECT_PRESET);
}

export function registerProductTools(ctx:Context,app:KanbanApp,messaging?:InterCardMessaging,extras:ProductToolExtras={}):()=>void{
 const disposers:Array<()=>void>=[];
 const architectGate=workflowArchitectGate(ctx);
 const plannerGate=presetGate(ctx,PROJECT_PLANNER_PRESET);
 const design=new Set(WORKFLOW_DESIGN_TOOLS);
 const plan=new Set(PLAN_TOOLS);
 const coordinationPlan=new Set(COORDINATION_PLAN_TOOLS);
 const gateOf=(name:string)=>design.has(name)?architectGate:plan.has(name)||coordinationPlan.has(name)?plannerGate:undefined;
 // The planner-only creation intent is enforced at call time through the same
 // projection the step gate reads; build it inside the mounted registration.
 const scoped={...extras,isProjectPlanner:presetPredicate(ctx,PROJECT_PLANNER_PRESET)};
 try{for(const definition of productToolDefinitions(app,app.boards,messaging,scoped)){if(ctx.tools.get(definition.name))throw new KanbanError('TOOL_CONFLICT','Another plugin already provides '+definition.name+'.');const gate=gateOf(definition.name);disposers.push(ctx.tools.register(definition,gate===undefined?{}:{when:gate}));}}
 catch(error){for(const off of disposers.reverse())off();throw error;}
 return()=>{for(const off of disposers.reverse())off();};
}