import React, { useRef, useState } from 'react';
import { attachmentSize } from '../../../attachments/bytes.js';
import { boardNameKey } from '../../../domain/workflow-transfer/plan.js';
import type {
  ClientApi, HubState, KanbanSnapshot, Problem, TransferProjectCandidate, TransferProjectDecision, WorkflowImportDecision,
  WorkflowImportEntry, WorkflowImportPlan, WorkflowImportResult, WorkflowImportSettlement,
} from '../../../shared/types.js';
import { useDirectoryPicker } from '../../services.js';
import { asProblem, ErrorNotice, Modal, type RunCommand } from '../../ui.js';
import type { TransferFilePort, TransferUploadProgress } from './transfer-files.js';
import { progressFraction, useTransferProgress } from './transfer-progress.js';

/**
 * Import: choose one archive, upload it, read what it would do, settle each board
 * conflict and each project, apply.
 *
 * The surface is one dialog. Choosing a file uploads it and renders its plan; the
 * plan's rows are the settlement controls; the projects step decides where the
 * tasks go; **Import** applies at once and the result view lists every outcome,
 * because a partial application is the behavior this product chose. A dialog
 * closed before applying asks the host to delete the upload it holds.
 */

/** The shared policy's labels: the row control uses the shorter form of the same choice. */
const POLICY_LABEL: Record<WorkflowImportSettlement, string> = { replace: 'Replace', copy: 'Create a copy', skip: 'Skip' };
const ROW_LABEL: Record<WorkflowImportSettlement, string> = { replace: 'Replace', copy: 'Copy', skip: 'Skip' };

/** How one conflict is settled, with the copy name the settlement uses. */
interface Settlement { readonly settlement: WorkflowImportSettlement; readonly copyName: string }

/** What the person decided for one project that no destination project holds. */
type ProjectChoice = { readonly action: 'adopt'; readonly path: string } | { readonly action: 'ignore' };

/** The settlement a conflict starts on: the shared policy, not yet overridden. */
function defaultSettlement(entry: WorkflowImportEntry, policy: WorkflowImportSettlement): Settlement {
  return { settlement: policy, copyName: entry.copyName ?? entry.name };
}

/** The settlements a freshly read plan starts with. */
function initialSettlements(entries: readonly WorkflowImportEntry[], policy: WorkflowImportSettlement): Record<string, Settlement> {
  const result: Record<string, Settlement> = {};
  for (const entry of entries) {
    if (entry.blockReason === 'name-conflict') result[entry.name] = defaultSettlement(entry, policy);
  }
  return result;
}

/**
 * Why one row's own settlement cannot be applied, or null when it can.
 *
 * Only a settlement the person configured is a row problem. An entry the host
 * already reported as unreadable is not one: the import applies the boards it can
 * and reports that entry as failed, which is the behavior the product chose.
 */
function rowProblem(entry: WorkflowImportEntry, settlement: Settlement | undefined, existing: readonly string[], copies: readonly string[]): string | null {
  if (entry.blockReason !== 'name-conflict' || settlement === undefined) return null;
  if (settlement.settlement !== 'copy') return null;
  const trimmed = settlement.copyName.trim();
  if (trimmed.length === 0) return 'A copy needs a name.';
  const folded = boardNameKey(trimmed);
  if (existing.includes(folded)) return 'A board named "' + trimmed + '" already exists in this Hub.';
  if (copies.filter(name => name === folded).length > 1) return 'Another copy uses the name "' + trimmed + '".';
  return null;
}

/** The stages a replacement would strand, as one sentence. */
function orphanedHint(orphaned: WorkflowImportEntry['orphaned']): string {
  return orphaned.map(value => 'stage "' + value.columnId + '" holds ' + String(value.cards) + ' card' + (value.cards === 1 ? '' : 's')).join(' and ') + ', which the imported workflow does not define. Move those cards first.';
}

/** One row's destination as a sentence, naming the board it would overwrite. */
function describeEntry(entry: WorkflowImportEntry, settlement: Settlement | undefined, targetName: string | undefined): string {
  if (entry.blockReason === 'invalid-workflow') return 'cannot be read, and will be reported as failed';
  if (entry.blockReason !== 'name-conflict') return entry.destination === 'create' ? 'creates a new board' : entry.destination;
  if (settlement === undefined) return 'needs a choice';
  if (settlement.settlement === 'replace') return targetName === undefined ? 'replaces the existing board' : 'replaces "' + targetName + '"';
  if (settlement.settlement === 'skip') return 'is left unchanged';
  return 'creates a copy as "' + settlement.copyName + '"';
}

const plural = (count: number, noun: string): string => String(count) + ' ' + (count === 1 ? noun : noun.endsWith('ch') ? noun + 'es' : noun + 's');

/** A hint on its own line, and a short one at its natural width: a board or project row stretches a plain hint. */
const HINT_LINE: React.CSSProperties = { flex: '1 1 100%' };
const HINT_FIT: React.CSSProperties = { flex: '0 0 auto' };

/** What a board brings besides its configuration, or null for a configuration-only board. */
function describeBrings(entry: WorkflowImportEntry): string | null {
  if (entry.level !== 'tasks') return null;
  return 'brings ' + plural(entry.taskCount, 'task') + ', ' + plural(entry.conversationCount, 'conversation') + ', ' + plural(entry.branchCount, 'branch');
}

/** Whether the person still owes a decision for this project: it has work and no destination. */
function needsDecision(project: TransferProjectCandidate, choices: Readonly<Record<string, ProjectChoice>>): boolean {
  if (project.match !== null) return false;
  if (project.taskCount === 0 && project.scheduleCount === 0) return false;
  const choice = choices[project.key];
  return choice === undefined || (choice.action === 'adopt' && choice.path.trim() === '');
}

export function ImportBoardsDialog({ hub, api, files, run, onClose, onApplied }: {
  hub: HubState;
  api?: ClientApi;
  files: TransferFilePort;
  run: RunCommand;
  onClose: () => void;
  onApplied?: (snapshot: KanbanSnapshot) => void;
}) {
  const picker = useDirectoryPicker();
  const [fileName, setFileName] = useState<string | null>(null);
  const [upload, setUpload] = useState<TransferUploadProgress | null>(null);
  const [plan, setPlan] = useState<WorkflowImportPlan | null>(null);
  const [policy, setPolicy] = useState<WorkflowImportSettlement>('copy');
  const [settlements, setSettlements] = useState<Record<string, Settlement>>({});
  // A row the person settled themselves stops following the shared policy; every
  // other conflict restates the policy when the person changes it.
  const [overridden, setOverridden] = useState<ReadonlySet<string>>(() => new Set());
  const [choices, setChoices] = useState<Readonly<Record<string, ProjectChoice>>>({});
  const [result, setResult] = useState<WorkflowImportResult | null>(null);
  const [pending, setPending] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<Problem | null>(null);
  // The upload the host holds for this dialog; it is discarded unless the import consumed it.
  const held = useRef<string | null>(null);
  const applyProgress = useTransferProgress(api, applying ? plan?.uploadId ?? null : null);
  const existing = hub.boards.map(board => boardNameKey(board.name));
  const entries = plan?.entries ?? [];
  const projects = plan?.projects ?? [];
  const conflicts = entries.filter(entry => entry.blockReason === 'name-conflict');
  const copyNames = conflicts
    .filter(entry => settlements[entry.name]?.settlement === 'copy')
    .map(entry => boardNameKey(settlements[entry.name]!.copyName));
  const problems = entries.flatMap(entry => {
    const reason = rowProblem(entry, settlements[entry.name], existing, copyNames);
    return reason === null ? [] : [reason];
  });
  const undecided = projects.filter(project => needsDecision(project, choices));
  // An applied plan is not applied again: the person chooses a file or closes, so a
  // second press cannot repeat a write the host has already committed.
  const canApply = plan !== null && !pending && api !== undefined && problems.length === 0 && undecided.length === 0 && result === null;

  function discard(): void {
    const uploadId = held.current;
    held.current = null;
    if (uploadId !== null) void Promise.resolve(api?.discardTransfer?.({ uploadId })).catch(() => undefined);
  }

  function close(): void { discard(); onClose(); }

  async function choose(): Promise<void> {
    setError(null);
    let chosen;
    try { chosen = await files.chooseFile(); }
    catch (failure) { setError(asProblem(failure)); return; }
    if (chosen === null) return;
    if (api?.readTransfer === undefined) { setError({ code: 'TRANSFER_UNAVAILABLE', message: 'This host cannot read a Hub archive.' }); return; }
    discard();
    setPlan(null); setResult(null); setChoices({}); setUpload(null);
    setFileName(chosen.name);
    setPending(true);
    try {
      const uploaded = await files.upload(chosen, setUpload);
      held.current = uploaded.uploadId;
      const read = await api.readTransfer({ hubId: hub.id, uploadId: uploaded.uploadId });
      setPlan(read);
      setSettlements(initialSettlements(read.entries, policy));
      setOverridden(new Set());
    } catch (failure) { setError(asProblem(failure)); setFileName(null); discard(); }
    finally { setPending(false); setUpload(null); }
  }

  /** Restate the shared policy on every conflict the person has not overridden. */
  function applyPolicy(next: WorkflowImportSettlement): void {
    setPolicy(next);
    if (plan === null) return;
    setSettlements(previous => {
      const merged: Record<string, Settlement> = {};
      for (const entry of plan.entries) {
        if (entry.blockReason !== 'name-conflict') continue;
        const current = previous[entry.name];
        merged[entry.name] = current !== undefined && overridden.has(entry.name) ? current : defaultSettlement(entry, next);
      }
      return merged;
    });
  }

  /** Settle one row, which stops it following the shared policy. */
  function settle(entry: WorkflowImportEntry, next: WorkflowImportSettlement, copyName?: string): void {
    setSettlements(previous => ({
      ...previous,
      [entry.name]: { settlement: next, copyName: copyName ?? previous[entry.name]?.copyName ?? entry.copyName ?? entry.name },
    }));
    setOverridden(previous => new Set(previous).add(entry.name));
  }

  function choose_(project: TransferProjectCandidate, choice: ProjectChoice | null): void {
    setChoices(previous => {
      const next = { ...previous };
      if (choice === null) delete next[project.key]; else next[project.key] = choice;
      return next;
    });
  }

  async function browse(project: TransferProjectCandidate): Promise<void> {
    if (picker === null) return;
    try {
      const picked = await picker.pick();
      if (picked !== null) choose_(project, { action: 'adopt', path: picked });
    } catch (failure) { setError(asProblem(failure)); }
  }

  async function apply(): Promise<void> {
    if (!canApply || plan === null) return;
    setPending(true); setApplying(true); setError(null); setResult(null);
    try {
      const decisions: WorkflowImportDecision[] = conflicts.map(entry => {
        const settlement = settlements[entry.name] ?? defaultSettlement(entry, policy);
        return { name: entry.name, settlement: settlement.settlement, ...(settlement.settlement === 'copy' ? { copyName: settlement.copyName.trim() } : {}), targetBoardId: entry.targetBoardId };
      });
      const decided: TransferProjectDecision[] = projects.flatMap(project => {
        const choice = choices[project.key];
        if (project.match !== null || choice === undefined) return [];
        return [choice.action === 'adopt' ? { key: project.key, action: 'adopt' as const, path: choice.path.trim() } : { key: project.key, action: 'ignore' as const }];
      });
      const snapshot = await run({ type: 'hub.transfer.import', hubId: hub.id, uploadId: plan.uploadId, decisions, projects: decided });
      // The host removes an applied upload itself, so there is nothing left to discard.
      held.current = null;
      onApplied?.(snapshot);
      setResult(snapshot.workflowImport ?? null);
    } catch (failure) { setError(asProblem(failure)); }
    finally { setPending(false); setApplying(false); }
  }

  const uploadFraction = upload === null ? null : progressFraction({ done: upload.sent, total: upload.total });

  return <Modal title="Import hub" onClose={close} busy={pending} size="settings">
    <div className="kb-panel">
      <div className="kb-form" aria-label="Import hub">
        <div className="kb-row">
          <span className="kb-hint" role="status">{fileName ?? 'No file chosen.'}</span>
          <button type="button" className="kb-button" disabled={pending} onClick={() => void choose()}>{fileName === null ? 'Choose file…' : 'Choose another file…'}</button>
        </div>
        <p className="kb-hint">Choose a ZIP archive exported from a Hub. Nothing is changed until you press Import.</p>
        {upload !== null && <div className="kb-field" role="status" aria-label="Upload progress">
          <span className="kb-hint">Uploading {attachmentSize(upload.sent)} of {attachmentSize(upload.total)}</span>
          <progress aria-label="Upload progress bar" max={upload.total} value={uploadFraction === null ? undefined : upload.sent} />
        </div>}
        {upload === null && pending && plan === null && <p className="kb-hint" role="status">Reading the archive…</p>}
        {plan !== null && <>
          <p className="kb-hint" role="status">Exported from <strong>{plan.origin}</strong>, to be imported into <strong>{hub.name}</strong>: {entries.length === 1 ? '1 board' : String(entries.length) + ' boards'}.</p>
          {conflicts.length > 0 && <div className="kb-field">
            <span>For every conflict, when a name already exists</span>
            <div className="kb-actions kb-policy-actions">
              {(['replace', 'copy', 'skip'] as const).map(value => <button key={value} type="button" className={policy === value ? 'kb-button kb-primary' : 'kb-button'} aria-pressed={policy === value} disabled={pending || result !== null} onClick={() => applyPolicy(value)}>{POLICY_LABEL[value]}</button>)}
            </div>
          </div>}
          <ul className="kb-project-list kb-board-list">
            {entries.map(entry => {
              const settlement = settlements[entry.name];
              const reason = rowProblem(entry, settlement, existing, copyNames);
              const brings = describeBrings(entry);
              return <li key={entry.name}>
                <strong>{entry.name}</strong>{' — '}<span>{describeEntry(entry, settlement, hub.boards.find(board => board.id === entry.targetBoardId)?.name)}</span>
                {entry.blockReason === 'name-conflict' && <span className="kb-badge">{overridden.has(entry.name) ? 'Custom choice' : 'Follows the policy'}</span>}
                {brings !== null && <span className="kb-hint" style={HINT_LINE}>{brings}</span>}
                {entry.blockReason === 'name-conflict' && <div className="kb-actions">
                  {(['replace', 'copy', 'skip'] as const).map(value => <button key={value} type="button" className="kb-button" aria-pressed={settlement?.settlement === value} aria-label={value + ' ' + entry.name} disabled={pending || result !== null} onClick={() => settle(entry, value)}>{ROW_LABEL[value]}</button>)}
                </div>}
                {entry.blockReason === 'name-conflict' && settlement?.settlement === 'copy' && <label className="kb-field kb-copy-name">Copy name
                  <input className="kb-input" aria-label={'Copy name for ' + entry.name} value={settlement.copyName} disabled={pending || result !== null} onChange={event => settle(entry, 'copy', event.target.value)} />
                </label>}
                {reason !== null && <p className="kb-problem" role="alert">{reason}</p>}
                {entry.awaitingProjectKeys.length > 0 && <p className="kb-hint">Projects awaiting adoption: {entry.awaitingProjectKeys.join(', ')}. The board keeps them in its scope; adopt or link them in Configuration → Projects.</p>}
                {entry.realigned.length > 0 && <p className="kb-hint">Renames {entry.realigned.map(value => value.from + ' to ' + value.to).join(', ')}, keeping their cards.</p>}
                {entry.orphaned.length > 0 && settlement?.settlement === 'replace' && <p className="kb-hint">Cannot replace yet: {orphanedHint(entry.orphaned)}.</p>}
                {entry.externalScriptSources.length > 0 && <p className="kb-hint">Reads an external file: {entry.externalScriptSources.join(', ')}.</p>}
              </li>;
            })}
          </ul>
          {plan.omittedPlans.length > 0 && <div className="kb-notice" role="group" aria-label="Plans the archive left out">
            <p>The archive does not carry these Coordination Plans, because a board they use was not exported with its tasks:</p>
            <ul className="kb-batch-list">{plan.omittedPlans.map(item => <li key={item.planId}><strong>{item.ownerTitle}</strong> — needs board <strong>{item.missingBoardName}</strong></li>)}</ul>
          </div>}
          {(plan.scheduleCount > 0 || plan.planCount > 0) && <p className="kb-hint">Also carries {plural(plan.scheduleCount, 'schedule')} (imported disabled) and {plural(plan.planCount, 'Coordination Plan')}.</p>}
          {projects.length > 0 && <section className="kb-field" aria-label="Projects">
            <h3>Projects</h3>
            <p className="kb-hint">Tasks belong to a project. Link each project to a folder on this computer, or ignore it and skip its tasks and schedules.</p>
            <ul className="kb-project-list">
              {projects.map(project => {
                const choice = choices[project.key];
                return <li key={project.key}>
                  <strong>{project.name}</strong>
                  <span className="kb-hint" style={HINT_FIT}>{plural(project.taskCount, 'task')}, {plural(project.scheduleCount, 'schedule')}</span>
                  {project.match !== null
                    ? <span className="kb-badge" aria-label={project.name + ' is linked'}>Linked to {project.match.name}</span>
                    : <div className="kb-actions">
                      <button type="button" className="kb-button" aria-pressed={choice?.action === 'adopt'} aria-label={'Adopt ' + project.name + ' from a folder'} disabled={pending || result !== null} onClick={() => choose_(project, { action: 'adopt', path: choice?.action === 'adopt' ? choice.path : '' })}>Use a folder</button>
                      <button type="button" className="kb-button" aria-pressed={choice?.action === 'ignore'} aria-label={'Ignore ' + project.name} disabled={pending || result !== null} onClick={() => choose_(project, { action: 'ignore' })}>Ignore</button>
                    </div>}
                  {project.match === null && choice?.action === 'adopt' && <div className="kb-input-row">
                    <input className="kb-input" aria-label={'Folder for ' + project.name} placeholder="/path/to/the/repository" value={choice.path} disabled={pending || result !== null} onChange={event => choose_(project, { action: 'adopt', path: event.target.value })} />
                    {picker !== null && <button type="button" className="kb-button" aria-label={'Browse a folder for ' + project.name} disabled={pending || result !== null} onClick={() => void browse(project)}>Browse…</button>}
                  </div>}
                  {project.match === null && choice?.action === 'ignore' && <p className="kb-hint" style={HINT_LINE}>Its tasks and schedules are skipped.</p>}
                  {needsDecision(project, choices) && <p className="kb-hint" style={HINT_LINE} role="status">Choose a folder or ignore this project before importing.</p>}
                </li>;
              })}
            </ul>
          </section>}
        </>}
        {applying && applyProgress !== null && applyProgress.phase !== 'finished' && applyProgress.phase !== 'failed' && <p className="kb-hint" role="status">Applying: {String(applyProgress.done)} of {String(applyProgress.total)}</p>}
        {result !== null && <ImportResultView result={result} />}
        <ErrorNotice problem={error} />
      </div>
    </div>
    <div className="kb-actions kb-actions-split">
      <span className="kb-actions-start kb-hint">{undecided.length > 0 && result === null ? plural(undecided.length, 'project') + ' still need a decision.' : ''}</span>
      <div className="kb-actions-end">
        <button type="button" className="kb-button" disabled={pending} onClick={close}>Close</button>
        {/* Once the import has run, the result is the end of it: the button would only sit there disabled. */}
        {result === null && <button type="button" className="kb-button kb-primary" disabled={!canApply} onClick={() => void apply()}>{pending && applying ? 'Importing…' : 'Import'}</button>}
      </div>
    </div>
  </Modal>;
}

/** Every outcome one applied import reports, listed by kind. */
function ImportResultView({ result }: { result: WorkflowImportResult }) {
  const imported = result.tasks.filter(task => task.status === 'imported').length;
  const skipped = result.tasks.filter(task => task.status === 'skipped').length;
  const failed = result.tasks.filter(task => task.status === 'failed').length;
  return <div className="kb-notice" role="status" aria-label="Import result">
    <p>Import finished.</p>
    <h3>Boards</h3>
    <ul className="kb-batch-list">{result.outcomes.map(outcome => <li key={outcome.name + outcome.status}><strong>{outcome.name}</strong>{' — '}{outcome.status}{outcome.status === 'failed' && outcome.reason !== undefined ? ': ' + outcome.reason : ''}</li>)}</ul>
    {result.adoptedProjects.length > 0 && <>
      <h3>Projects</h3>
      <ul className="kb-batch-list">{result.adoptedProjects.map(project => <li key={project.projectId}><strong>{project.name}</strong>{' — registered from the chosen folder'}</li>)}</ul>
    </>}
    {result.tasks.length > 0 && <>
      <h3>Tasks</h3>
      <p className="kb-hint">{String(imported)} imported, {String(skipped)} skipped, {String(failed)} failed.</p>
      <ul className="kb-batch-list">{result.tasks.map(task => <li key={task.taskId}>
        <strong>{task.title}</strong>{' ('}{task.boardName}{') — '}{task.status}{task.reason !== undefined ? ': ' + task.reason : ''}
        {task.status === 'imported' && <span className="kb-hint">{' '}{plural(task.conversations, 'conversation')}{task.branch === undefined ? '' : ', branch ' + (task.branch.name ?? '') + ' ' + task.branch.status + (task.branch.reason === undefined ? '' : ' (' + task.branch.reason + ')')}{task.worktree ? ', worktree created' : ''}</span>}
      </li>)}</ul>
    </>}
    {result.schedules.length > 0 && <>
      <h3>Schedules</h3>
      <ul className="kb-batch-list">{result.schedules.map(item => <li key={'s' + item.id}><strong>{item.title}</strong>{' — '}{item.status}{item.status === 'imported' ? ' (disabled)' : ''}{item.reason !== undefined ? ': ' + item.reason : ''}</li>)}</ul>
    </>}
    {result.plans.length > 0 && <>
      <h3>Coordination Plans</h3>
      <ul className="kb-batch-list">{result.plans.map(item => <li key={'p' + item.id}><strong>{item.title}</strong>{' — '}{item.status}{item.reason !== undefined ? ': ' + item.reason : ''}</li>)}</ul>
    </>}
    {result.cleanupFailure !== undefined && <p className="kb-hint">Cleaning up the projects nothing names any more did not finish: {result.cleanupFailure.message}. The boards above landed; the Projects section lists what is left.</p>}
  </div>;
}
