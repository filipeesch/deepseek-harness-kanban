import { mkdtemp, mkdir, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';import os from 'node:os';
import { HubRepository } from '../../src/host/hub-repository.js';
import { KanbanApp } from '../../src/host/app.js';
import type { SessionModelPort } from '../../src/host/session-model.js';
import type { SessionPresetPort } from '../../src/host/session-preset.js';
import type { BoardState, ConversationFacts, CreateWorktree, GitProject, HubState, KanbanMeta, NewTask, PendingUserWorkKind, Project, ProjectLocation, SettledTurn, Task } from '../../src/shared/types.js';
import type { LocatedTask } from '../../src/host/hub-repository.js';
import { pendingUserWork } from '../../src/domain/pending-user-work.js';
import type { HubStorage, SessionPort, StageInstructionDelivery, GitPort, GitRepository, GitTree, WorkspacePort, WorkspaceInfo, WorkspaceEnsureOptions, ProjectProbe, HumanPromptContent } from '../../src/shared/ports.js';
import type { ConversationIdleReport } from '../../src/shared/conversation-idle.js';
import type { BoardRevisionPort } from '../../src/host/board-administration.js';
import type { TurnBoundaryPort } from '../../src/host/turn-identity.js';
import { KanbanError } from '../../src/shared/errors.js';
import { isGitProject } from '../../src/shared/project.js';
import { hasOnwardRoute } from '../../src/domain/transitions.js';
import { fillMissingContext } from '../support/coordination-context.js';
import { createScriptedLease } from '../../src/host/scripted/index.js';
import type { HubSharingService } from '../../src/host/sharing/service.js';
import type { TeamFiles } from '../../src/host/team-files/service.js';
import type { QuestionDraftStore, QuestionStore } from '../../src/host/question-storage.js';

export const RESTRICTED_WORKFLOW = [
  'name: Restricted Flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions: [plan]',
  '  - id: plan',
  '    label: Plan',
  '  - id: done',
  '    label: Done',
  '  - id: review',
  '    label: Review',
  '    on_enter_prompt: |',
  '      Review carefully.',
  '',
].join('\n');
export class MemoryHubStorage implements HubStorage {
 readonly verifiedReadAfterFailedSave = true as const;
 hubs=new Map<string,HubState>(); meta:KanbanMeta={settingsRevision:0}; failSave=false; failLoad=false; failDelete=false;
 async loadAll(){if(this.failLoad)throw new Error('Load failed.');return {hubs:[...this.hubs.values()].map(value=>structuredClone(value)),meta:structuredClone(this.meta)};}
 async saveHub(value:HubState){if(this.failSave)throw new Error('Disk is full.');this.hubs.set(value.id,structuredClone(value));}
 async deleteHub(id:string){if(this.failDelete)throw new Error('Delete failed.');this.hubs.delete(id);}
 async saveMeta(value:KanbanMeta){if(this.failSave)throw new Error('Disk is full.');this.meta=structuredClone(value);}
 async close(){}
}
/** @deprecated Use MemoryHubStorage. Kept for legacy migration tests. */
export class MemoryStorage {value:BoardState|null=null;async load(){return structuredClone(this.value);}async save(value:BoardState){this.value=structuredClone(value);}}
export class TestSessions implements SessionPort {
 dirs=new Map<string,string>();lineage=new Map<string,{parentSessionId?:string;origin?:'subagent'}>();workspaceIds=new Map<string,string|undefined>();busy=new Set<string>();awaiting=new Set<string>();approvals=new Set<string>();queued=new Set<string>();settled=new Map<string,SettledTurn>();sent:Array<{id:string;text:string;requestId?:string;kind:'prompt'|'stage-instruction';summary?:string;files?:string[]}>=[];archived:string[]=[];failSend=false;background=new Map<string,Array<{id:string;label:string}>>();settledJobs=new Set<string>();cancelled:string[]=[];private count=0;private requests=new Set<string>();
 async create(cwd:string,workspaceId?:string){const id='session-'+(++this.count);this.dirs.set(id,cwd);this.workspaceIds.set(id,workspaceId);return id;}
 async directory(id:string){const value=this.dirs.get(id);if(!value)throw new KanbanError('SESSION_NOT_FOUND','Missing test session.');return value;}
 async validateDirectory(id:string,expected:string):Promise<void>{
  let target:string;let current:string;
  try{target=await realpath(expected);current=await realpath(await this.directory(id));if(!(await stat(target)).isDirectory()||!(await stat(current)).isDirectory())throw new Error('Expected a directory.');}
  catch{throw new KanbanError('CONTEXT_UNAVAILABLE','The expected task directory or native conversation directory is missing or unavailable.');}
  if(current!==target)throw new KanbanError('CONTEXT_MISMATCH','The native conversation is not in the configured task directory.');
 }
 async setDirectory(id:string,cwd:string){if(this.busy.has(id))throw new KanbanError('SESSION_BUSY','Busy test session.');this.dirs.set(id,cwd);}
 idleReads=new Map<string,number>();
 async isIdle(id:string){this.idleReads.set(id,(this.idleReads.get(id) ?? 0)+1);return !this.busy.has(id) && (this.background.get(id)?.length ?? 0) === 0;}
 /** How many idleness reads one conversation received; the deletion gates are counted here. */
 idleReadCount(id:string){return this.idleReads.get(id) ?? 0;}
 async idleReport(id:string):Promise<ConversationIdleReport>{const blockers:ConversationIdleReport['blockers'][number][]=[];
  if(this.busy.has(id))blockers.push({family:'turn'});
  for(const job of this.background.get(id)??[])blockers.push({family:'job',id:job.id,label:job.label});
  return {idle:blockers.length===0,blockers};}
 async cancelJob(id:string,jobId:string){const jobs=this.background.get(id)??[];const found=jobs.find(job=>job.id===jobId);
  if(found===undefined){if(this.settledJobs.has(jobId))return 'already-finished' as const;throw new KanbanError('JOB_NOT_OWNED','The background job does not belong to this conversation.');}
  this.background.set(id,jobs.filter(job=>job.id!==jobId));this.settledJobs.add(jobId);this.cancelled.push(jobId);return 'requested' as const;}
 async send(id:string,text:string,requestId?:string){if(this.failSend)throw new KanbanError('SEND_FAILED','Injected native admission failure.');if(requestId&&this.requests.has(requestId))return;if(requestId)this.requests.add(requestId);this.sent.push({id,text,requestId,kind:'prompt'});}
 async sendHumanPrompt(id:string,content:HumanPromptContent,requestId:string){if(this.failSend)throw new KanbanError('SEND_FAILED','Injected native admission failure.');if(this.requests.has(requestId))return;this.requests.add(requestId);const text=content.flatMap(part=>part.type==='text'?[part.text]:[]).join('\n');const files=content.flatMap(part=>part.type==='file'?[part.receiptId]:[]);this.sent.push({id,text,requestId,kind:'prompt',...(files.length===0?{}:{files})});}
 /** Exact queued-prompt facts for the attempt reconciliation tests. */
 exactQueue=false;
 promptIds=new Set<string>();
 promptQueued(_id:string,requestId:string){return this.exactQueue?this.promptIds.has(requestId):undefined;}
 async deliverStageInstruction(id:string,delivery:StageInstructionDelivery){if(this.failSend)throw new KanbanError('SEND_FAILED','Injected native admission failure.');if(this.requests.has(delivery.requestId))return;this.requests.add(delivery.requestId);this.sent.push({id,text:delivery.text,requestId:delivery.requestId,kind:'stage-instruction',summary:delivery.summary});}
 titles=new Map<string,string>();
 async title(id:string,value:string){this.titles.set(id,value);}
 async archive(id:string,options:{beforeMutation?:()=>void}={}){if(!await this.isIdle(id))throw new KanbanError('SESSION_ACTIVE','Active conversations cannot be archived by task cleanup.');options.beforeMutation?.();this.archived.push(id);}

 async facts(id:string):Promise<ConversationFacts>{const kinds:PendingUserWorkKind[]=[];if(this.awaiting.has(id))kinds.push('native-question');if(this.approvals.has(id))kinds.push('approval');return {running:this.busy.has(id),background:[],pending:pendingUserWork(kinds,this.queued.has(id)?1:0),settledTurn:this.settled.get(id)??null};}
 artifacts=new Map<string,{kind:string;path:string;revision:string}>();
 async locate(id:string){return this.artifacts.get(id);}
 async directories(){return [...this.dirs].map(([sessionId,directory])=>({sessionId,directory}));}
 seedSubagent(parent:string,child:string,directory:string,origin:'subagent'|undefined='subagent'){this.dirs.set(child,directory);this.lineage.set(child,{parentSessionId:parent,...(origin?{origin}:{})});return child;}
 /** Seed a fork of a task conversation: a direct parent link with no subagent origin. */
 seedFork(parent:string,child:string,directory:string){this.dirs.set(child,directory);this.lineage.set(child,{parentSessionId:parent});return child;}
 async topology(within?:string){
  const related=within===undefined?[]:[...this.dirs].filter(([,directory])=>inside(within,directory)).map(([sessionId,directory])=>({sessionId,directory}));
  return {related,lineage:[...this.dirs.keys()].map(sessionId=>({sessionId,...(this.lineage.get(sessionId)??{})}))};
 }
}
function inside(root:string,candidate:string):boolean{const part=path.relative(root,candidate);return part===''||(!path.isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+path.sep));}
export class TestGit implements GitPort {
 trees=new Map<string,GitTree>();created=0;removed:string[]=[];repaired:string[]=[];repairCalls:Array<{paths:string[];sessionIds:string[]}>=[];projectDirectoryCalls=0;projectDirectoryFailure:KanbanError|undefined;branchNames=['main','feature'];
 async branches(){return [...this.branchNames];}
 sourceCommits=new Map<string,string>();
 async sourceCommit(_project:GitProject,sourceBranch:string){return this.sourceCommits.get(sourceBranch)??'test-source-commit';}
 async branchTip(_project:GitProject,branchName:string){if(!this.branchNames.includes(branchName))return undefined;return this.sourceCommits.get(branchName)??'test-source-commit';}
 async clearRegistration(_project:GitProject,_root:string){this.clearedRegistrations.push(_root);}
 clearedRegistrations:string[]=[];
 async projectDirectory(project:GitProject,root?:string){this.projectDirectoryCalls++;if(this.projectDirectoryFailure)throw this.projectDirectoryFailure;return root?path.join(root,path.relative(project.gitRootPath,project.projectPath)):project.projectPath;}
 async inspect(_project:GitProject,root:string){const tree=this.trees.get(root);if(!tree)throw new KanbanError('NOT_WORKTREE','Not a test worktree.');return {...tree};}
 async localChanges(_project:GitProject,root:string){return this.trees.get(root)?.dirty===true;}
 async assertRemovable(_project:GitProject,root:string){if(this.trees.has(root))return;const present=await stat(root).then(()=>true,()=>false);if(present)throw new KanbanError('WORKTREE_NOT_REGISTERED','Refusing to remove a directory that is not a registered worktree.');}
 async create(project:GitProject,request:CreateWorktree,_ids?:string[],_signal?:AbortSignal,_repository?:GitRepository,options?:{beforeWrite?:()=>void|Promise<void>}){await options?.beforeWrite?.();this.created++;await mkdir(await this.projectDirectory(project,request.path),{recursive:true});const tree={path:request.path,branch:request.branchName,dirty:false,commonDirectory:path.join(project.gitRootPath,'.git')};this.trees.set(request.path,tree);return tree;}
 async remove(_project:GitProject,root:string,discard:boolean){const tree=this.trees.get(root);if(tree?.dirty&&!discard)throw new KanbanError('DISCARD_REQUIRED','Confirm discard.',{path:root});this.trees.delete(root);this.removed.push(root);}
 async repair(_project:GitProject,roots:string[],sessionIds:string[]){this.repaired.push(...roots);this.repairCalls.push({paths:[...roots],sessionIds:[...sessionIds]});}
 async resolve(project:GitProject):Promise<GitRepository>{return {project,root:project.gitRootPath,projectPath:project.projectPath,commonDirectory:path.join(project.gitRootPath,'.git'),registered:async()=>[...this.trees.keys()].map(value=>({path:value,locked:false,prunable:false})),invalidate(){}};}
 async assertPolicy(){}
}
export class TestProjectProbe implements ProjectProbe {
 locations=new Map<string,ProjectLocation>();
 async inspect(pathValue:string):Promise<ProjectLocation>{return this.locations.get(pathValue)??{kind:'folder',projectPath:pathValue};}
}
export class TestWorkspaces implements WorkspacePort {
 byPath=new Map<string,WorkspaceInfo>();byId=new Map<string,WorkspaceInfo>();deleted:string[]=[];setHiddenCalls:Array<{id:string;hidden:boolean}>=[];supportsHidden=true;setHiddenFailure:Error|undefined;private count=0;
 async ensure(path:string,options:WorkspaceEnsureOptions={}){const existing=this.byPath.get(path);if(existing)return {workspace:existing,owned:false};const workspace:WorkspaceInfo={id:'workspace-'+(++this.count),path,title:options.title??path,sessionIds:[],hidden:this.supportsHidden&&options.hidden===true};this.byPath.set(path,workspace);this.byId.set(workspace.id,workspace);return {workspace,owned:true};}
 get(id:string){return this.byId.get(id);}
 async setHidden(id:string,hidden:boolean){if(!this.supportsHidden)return;this.setHiddenCalls.push({id,hidden});if(this.setHiddenFailure)throw this.setHiddenFailure;const value=this.byId.get(id);if(value)value.hidden=hidden;}
 async delete(id:string){this.deleted.push(id);const value=this.byId.get(id);if(value)this.byPath.delete(value.path);this.byId.delete(id);}
}
export async function fixture(options:{turnBoundary?:TurnBoundaryPort;sharing?:HubSharingService;teamFiles?:TeamFiles;models?:SessionModelPort;presets?:SessionPresetPort;questionStore?:QuestionStore;questionDraftStore?:QuestionDraftStore;questionRevisionStore?:import('../../src/host/question-storage.js').QuestionRevisionStore;history?:(sessionId:string)=>Promise<readonly unknown[]>;report?:(error:unknown)=>void;retainedCheckoutExists?:(path:string)=>Promise<boolean>;retainedCheckoutPruneIntervalMs?:number;revisions?:BoardRevisionPort;taskAttachments?:import('../../src/host/task-attachments/store.js').TaskAttachmentStore;answerAttachments?:import('../../src/host/task-attachments/store.js').TaskAttachmentStore;taskMessageDelivery?:import('../../src/shared/ports.js').TaskMessageDeliveryPort;agentAvailability?:()=>Promise<import('../../src/domain/workflow-warnings.js').AgentAvailability|undefined>;hostMetrics?:boolean}={}){const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'dsh-kanban-host-')));const gitRoot=path.join(root,'repo');const projectPath=path.join(gitRoot,'apps','web');await mkdir(projectPath,{recursive:true});const storage=new MemoryHubStorage();const hubs=await HubRepository.open(storage,{id:(()=>{let n=0;return()=>`test-${++n}`;})(),now:(()=>new Date().toISOString())});const store=hubs.defaultHub();const project=await store.saveProject({name:'Web',projectPath,gitRootPath:gitRoot}) as GitProject;const hub=hubs.requireHub(hubs.defaultHubId());const board=hub.boards[0]!;const sessions=new TestSessions();const git=new TestGit();const workspaces=new TestWorkspaces();const probe=new TestProjectProbe();probe.locations.set(projectPath,{kind:'git',projectPath,gitRootPath:gitRoot,defaultBranch:'main'});probe.locations.set(gitRoot,{kind:'git',projectPath:gitRoot,gitRootPath:gitRoot,defaultBranch:'main'});const app=new KanbanApp(hubs,sessions,git,{probe,scriptedLease:createScriptedLease(path.join(root,'kanban-private','scripted')),...(options.turnBoundary===undefined?{}:{turnBoundary:options.turnBoundary}),...(options.history===undefined?{}:{history:options.history}),...(options.report===undefined?{}:{report:options.report}),...(options.questionStore===undefined?{}:{questionStore:options.questionStore}),...(options.questionDraftStore===undefined?{}:{questionDraftStore:options.questionDraftStore}),...(options.questionRevisionStore===undefined?{}:{questionRevisionStore:options.questionRevisionStore}),...(options.models===undefined?{}:{models:options.models}),...(options.presets===undefined?{}:{presets:options.presets}),...(options.sharing===undefined?{}:{sharing:options.sharing}),...(options.teamFiles===undefined?{}:{teamFiles:options.teamFiles}),...(options.retainedCheckoutExists===undefined?{}:{retainedCheckoutExists:options.retainedCheckoutExists}),...(options.retainedCheckoutPruneIntervalMs===undefined?{}:{retainedCheckoutPruneIntervalMs:options.retainedCheckoutPruneIntervalMs}),...(options.revisions===undefined?{}:{revisions:options.revisions}),...(options.taskAttachments===undefined?{}:{taskAttachments:options.taskAttachments}),...(options.answerAttachments===undefined?{}:{answerAttachments:options.answerAttachments}),...(options.taskMessageDelivery===undefined?{}:{taskMessageDelivery:options.taskMessageDelivery}),...(options.agentAvailability===undefined?{}:{agentAvailability:options.agentAvailability}),...(options.hostMetrics===undefined?{}:{hostMetrics:options.hostMetrics})},workspaces);return {root,gitRoot,projectPath,storage,hubs,store,hub,board,project,sessions,git,workspaces,probe,app,async close(){await app.close();if(path.dirname(root)!==await realpath(os.tmpdir())||!path.basename(root).startsWith('dsh-kanban-host-')||await realpath(root)!==root)throw new Error('Unsafe test cleanup target');await rm(root,{recursive:true,force:true});}};}

/** Seed a task's first conversation, recording the base-project choice when the fixture project is Git-backed. */
export async function taskWithConversation(app: KanbanApp, input: NewTask): Promise<Task> {
  const task = await app.createTask(input);
  const located = app.locator.byTask(task.id);
  if (!located) throw new Error('The created task is not locatable.');
  if (isGitProject(located.project) && !task.worktree && !task.worktreeDismissed) await app.command({ type: 'worktree.dismiss', taskId: task.id });
  await app.createConversation(task.id);
  return app.hubs.requireTask(task.id).task;
}

/** One fake LocatedTask for policy tests that never persist board state. */
export function fakeLocatedTask(input: { hubId?: string; hubName?: string; boardName?: string; taskId: string; title: string; open?: readonly string[]; closed?: readonly string[]; agents?: readonly string[]; roles?: Record<string, { agent: string }>; columnId?: string; stageAgents?: Record<string, string> }): LocatedTask {
  const closed = [...(input.closed ?? [])];
  const task = {
    id: input.taskId, title: input.title, description: '', columnId: input.columnId ?? 'todo', position: 0, projectId: 'p',
    sessionIds: [...(input.open ?? []), ...closed], closedSessionIds: closed, effectiveCwd: '/repo',
    worktree: null, operation: null, createdAt: '', updatedAt: '',
    ...(input.roles === undefined ? {} : { sessionRoles: input.roles }),
  };
  return {
    hubId: input.hubId ?? 'hub',
    hub: { id: input.hubId ?? 'hub', name: input.hubName ?? 'Hub' },
    board: {
      id: 'board', name: input.boardName ?? 'Board',
      workflow: { name: 'Flow', initialColumnId: 'todo', columns: [{ id: 'todo', name: 'Todo', ...(input.stageAgents?.todo === undefined ? {} : { agent: input.stageAgents.todo }) }, { id: 'plan', name: 'Plan', ...(input.stageAgents?.plan === undefined ? {} : { agent: input.stageAgents.plan }) }], groups: [], ...(input.agents === undefined ? {} : { agents: [{ id: 'main', name: 'Main' }, ...input.agents.map(id => ({ id, name: id === 'principal' ? 'Principal Engineer' : id }))] }) },
    },
    project: { id: 'p', name: 'Project', projectKey: 'p', projectPath: '/repo' },
    task,
  } as unknown as LocatedTask;
}

/** Create an empty plan and, when a test needs one, patch its members and gates in. */
export async function planWith(store: any, input: {
  ownerTaskId: string;
  members?: readonly string[];
  gates?: readonly any[];
}): Promise<any> {
  const plan = await store.createCoordinationPlan({ ownerTaskId: input.ownerTaskId });
  if ((input.members ?? []).length === 0 && (input.gates ?? []).length === 0) return plan;
  const patched = await store.patchCoordinationPlan(plan.id, {
    expectedRevision: plan.revision,
    ...(input.members === undefined ? {} : { addMembers: input.members }),
    ...(input.gates === undefined ? {} : { upsertGates: input.gates }),
  });
  return patched.plan;
}

/** Apply a patch and return the new plan record. */
export async function patchPlan(store: any, planId: string, patch: any): Promise<any> {
  const result = await store.patchCoordinationPlan(planId, patch);
  return result.plan;
}

/** Start a plan with a default message for tests that do not assert the message. */
export async function startPlan<T = any>(store: any, planId: string, expectedRevision: number, options: { message?: string; maxParallel?: number; nativeBusy?: (taskId: string) => boolean } = {}): Promise<T> {
  const start = () => store.startCoordinationPlan(planId, {
    expectedRevision,
    message: options.message ?? 'Start your work.',
    ...(options.maxParallel === undefined ? {} : { maxParallel: options.maxParallel }),
    ...(options.nativeBusy === undefined ? {} : { nativeBusy: options.nativeBusy }),
  });
  try {
    return await start();
  } catch (error) {
    if (error instanceof Error && error.message.includes('has no gate context for the stage')) {
      // Tests whose subject is not the context rule complete the context and start again.
      await store.transact((draft: any) => { fillMissingContext(draft, planId); });
      return await start();
    }
    if (!(error instanceof Error) || !error.message.includes('No member of this plan can be woken')) throw error;
    // Guard-focused tests start plans whose only gated member is intentionally blocked.
    // Add an ungated wakeable member so Start can activate the guard under the new rule.
    const record = store.coordinationPlan(planId)!.plan;
    const owner = store.requireTask(record.ownerTaskId);
    const driver = await store.createTask({ projectId: owner.projectId, boardId: owner.boardId, title: 'Wake driver ' + planId, description: '' });
    await store.transact((draft: any) => {
      const plan = draft.coordination.plans.find((value: any) => value.id === planId);
      if (plan === undefined) return;
      if (!plan.members.includes(driver.id)) plan.members.push(driver.id);
      const board = draft.boards.find((value: any) => value.id === owner.boardId);
      const task = draft.tasks.find((value: any) => value.id === driver.id);
      if (board === undefined || task === undefined) return;
      const initial = board.workflow.columns.find((column: any) => column.id === board.workflow.initialColumnId);
      const canWake = (column: any) => column !== undefined && column.scripted === undefined && hasOnwardRoute(board.workflow, column.id);
      if (!canWake(initial)) {
        const target = board.workflow.columns.find((column: any) => column.id !== board.workflow.initialColumnId && canWake(column));
        if (target !== undefined) task.columnId = target.id;
      }
      fillMissingContext(draft, planId);
    });
    return start();
  }
}
