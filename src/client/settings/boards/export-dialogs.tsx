import React, { useMemo, useState } from 'react';
import { attachmentSize } from '../../../attachments/bytes.js';
import { encodeTransferExportQuery, TRANSFER_EXPORT_ROUTE } from '../../../shared/transfer-routes.js';
import type {
  ClientApi, HubState, Problem, TransferBoardSelection, TransferCategories, TransferLevel, TransferPrepareResult, TransferActiveReason } from '../../../shared/types.js';
import { asProblem, ErrorNotice, Modal } from '../../ui.js';
import { SegmentedControl } from '../../segmented.js';
import { newTransferProgressId, type TransferFilePort } from './transfer-files.js';
import { progressFraction, TRANSFER_POLL_MS, useTransferProgress } from './transfer-progress.js';

/**
 * Export: choose boards and a level for each, review what the archive would carry,
 * then download it as one ZIP archive.
 *
 * Preparing is a separate step because the archive can be large and can carry
 * secrets: the person sees the estimate, the unencrypted-conversations warning, the
 * tasks that block the export, the checkouts whose uncommitted changes stay behind,
 * and the plans left out, before anything is read. The download button stays
 * unavailable until the preparation is current and every confirmation is given.
 */

const LEVEL_OPTIONS: ReadonlyArray<{ readonly value: TransferLevel; readonly label: string }> = [
  { value: 'config', label: 'Configuration only' },
  { value: 'tasks', label: 'Configuration and tasks' },
];

/** Typed over the union so that a reason the host can send and the dialog cannot name fails the build. */
const REASON_LABEL: Record<TransferActiveReason, string> = {
  turn: 'running a turn',
  subagent: 'running a subagent',
  job: 'running a background job',
  'checkout-operation': 'running a checkout operation',
  'pending-transition': 'has a pending transition',
  scripted: 'running a scripted execution',
  'first-start': 'waiting for its first start',
  'held-message': 'holding a message for a later stage',
  'held-entry': 'held back by a Coordination Plan',
};

const CATEGORY_LABEL = { conversations: 'Conversations', attachments: 'Attachments', code: 'Code (git branches)' } as const;
/** Keeps a short hint at its natural width inside a board row, which otherwise stretches it. */
const HINT_FIT: React.CSSProperties = { flex: '0 0 auto' };
const NO_CATEGORIES: TransferCategories = { conversations: false, attachments: false, code: false };

/** What the last preparation was computed for, so a later change makes it stale. */
interface PreparedFor { readonly boards: string; readonly categories: TransferCategories }

export function ExportBoardsDialog({ hub, api, files, onClose, progressIntervalMs = TRANSFER_POLL_MS }: {
  hub: HubState;
  api?: ClientApi;
  files: TransferFilePort;
  onClose: () => void;
  /** How often the download's progress is read; the default suits a person watching. */
  progressIntervalMs?: number;
}) {
  const [levels, setLevels] = useState<Readonly<Record<string, TransferLevel>>>(() => Object.fromEntries(hub.boards.map(board => [board.id, 'config' as TransferLevel])));
  const [categories, setCategories] = useState<TransferCategories>({ conversations: true, attachments: true, code: true });
  const [prepared, setPrepared] = useState<TransferPrepareResult | null>(null);
  const [preparedFor, setPreparedFor] = useState<PreparedFor | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Problem | null>(null);
  const [confirmDirty, setConfirmDirty] = useState(false);
  const [confirmConversations, setConfirmConversations] = useState(false);
  const [downloadId, setDownloadId] = useState<string | null>(null);
  const progress = useTransferProgress(api, downloadId, progressIntervalMs);

  const selectedIds = hub.boards.filter(board => levels[board.id] !== undefined).map(board => board.id);
  const allSelected = hub.boards.length > 0 && selectedIds.length === hub.boards.length;
  const selection: TransferBoardSelection[] = selectedIds.map(boardId => ({ boardId, level: levels[boardId]! }));
  const anyTasks = selection.some(entry => entry.level === 'tasks');
  // Categories only mean something for a board exported with tasks.
  const effective = anyTasks ? categories : NO_CATEGORIES;
  const selectionKey = useMemo(() => JSON.stringify(selection), [selection.map(entry => entry.boardId + ':' + entry.level).join(',')]);
  const stale = prepared === null || preparedFor === null || preparedFor.boards !== selectionKey
    || (Object.keys(effective) as Array<keyof TransferCategories>).some(key => effective[key] && !preparedFor.categories[key]);
  const label = selectedIds.length === 1 ? '1 board selected' : String(selectedIds.length) + ' boards selected';
  const current = stale ? null : prepared;
  const needsConversationConfirm = current !== null && anyTasks && effective.conversations;
  const blockedByActive = current !== null && current.active.length > 0;
  const needsDirty = current !== null && current.dirty.length > 0;
  const downloading = downloadId !== null && progress !== null && progress.phase !== 'finished' && progress.phase !== 'failed';
  const canPrepare = selectedIds.length > 0 && !pending && api?.prepareTransfer !== undefined;
  const canDownload = current !== null && selectedIds.length > 0 && !pending && !downloading && !blockedByActive
    && (!needsDirty || confirmDirty) && (!needsConversationConfirm || confirmConversations);

  function invalidate(): void { setDownloadId(null); setError(null); }

  function toggleBoard(boardId: string): void {
    setLevels(previous => {
      const next = { ...previous };
      if (next[boardId] === undefined) next[boardId] = 'config'; else delete next[boardId];
      return next;
    });
    invalidate();
  }

  function setLevel(boardId: string, level: TransferLevel): void {
    setLevels(previous => ({ ...previous, [boardId]: level }));
    invalidate();
  }

  function toggleCategory(key: keyof TransferCategories): void {
    setCategories(previous => ({ ...previous, [key]: !previous[key] }));
    invalidate();
  }

  async function prepare(): Promise<void> {
    if (api?.prepareTransfer === undefined || selection.length === 0) return;
    setPending(true); setError(null); setDownloadId(null);
    try {
      const result = await api.prepareTransfer({ hubId: hub.id, boards: selection, categories: effective });
      setPrepared(result);
      setPreparedFor({ boards: selectionKey, categories: effective });
      setConfirmDirty(false); setConfirmConversations(false);
    } catch (failure) { setError(asProblem(failure)); setPrepared(null); setPreparedFor(null); }
    finally { setPending(false); }
  }

  function download(): void {
    if (!canDownload || current === null) return;
    const progressId = newTransferProgressId();
    const url = TRANSFER_EXPORT_ROUTE + '?' + encodeTransferExportQuery({ hubId: hub.id, boards: selection, categories: effective, confirmDirty: needsDirty && confirmDirty, progressId });
    setError(null);
    setDownloadId(progressId);
    try { files.startDownload(url, current.fileName); }
    catch (failure) { setDownloadId(null); setError(asProblem(failure)); }
  }

  const estimate = current?.estimate;
  const rows = estimate === undefined ? [] : [
    { key: 'configuration', name: 'Configuration', bytes: estimate.configuration },
    ...(anyTasks ? [{ key: 'tasks', name: 'Tasks', bytes: estimate.tasks }] : []),
    ...(anyTasks ? (['conversations', 'attachments', 'code'] as const).map(key => ({ key, name: CATEGORY_LABEL[key], bytes: effective[key] ? estimate[key] : null })) : []),
  ];
  const total = rows.reduce((sum, row) => sum + (row.bytes ?? 0), 0);
  const fraction = progress === null ? null : progressFraction(progress);

  return <Modal title="Export hub" onClose={onClose} busy={pending} size="settings">
    <div className="kb-panel">
      <div className="kb-form" aria-label="Export hub">
        <p className="kb-hint">Choose the boards to include and what each one carries. They are downloaded as one ZIP archive.</p>
        <div className="kb-row">
          <span className="kb-hint" role="status">{hub.boards.length === 0 ? 'This Hub has no boards.' : label}</span>
          <button type="button" className="kb-button" disabled={pending || hub.boards.length === 0} onClick={() => { setLevels(allSelected ? {} : Object.fromEntries(hub.boards.map(board => [board.id, levels[board.id] ?? 'config' as TransferLevel]))); invalidate(); }}>{allSelected ? 'Clear selection' : 'Select all'}</button>
        </div>
        {selectedIds.length === 0 && hub.boards.length > 0 && <p className="kb-hint" role="status">Select at least one board to export.</p>}
        <ul className="kb-project-list kb-board-list">
          {hub.boards.map(board => {
            const level = levels[board.id];
            const taskCount = hub.tasks.filter(task => task.boardId === board.id).length;
            return <li key={board.id}>
              <label className="kb-field kb-checkbox-row">
                <input type="checkbox" checked={level !== undefined} disabled={pending} aria-label={'Include board ' + board.name} onChange={() => toggleBoard(board.id)} />
                <strong>{board.name}</strong>
              </label>
              <span className="kb-hint" style={HINT_FIT}>{taskCount === 1 ? '1 task' : String(taskCount) + ' tasks'}</span>
              {level !== undefined && <SegmentedControl label={'Level for ' + board.name} options={LEVEL_OPTIONS} value={level} disabled={pending} onChange={value => setLevel(board.id, value)} />}
            </li>;
          })}
        </ul>
        {anyTasks && <div className="kb-field" role="group" aria-label="Categories to include">
          <span className="kb-field-label">Include with the tasks</span>
          <div className="kb-actions">
            {(Object.keys(CATEGORY_LABEL) as Array<keyof TransferCategories>).map(key => <label key={key} className="kb-checkbox-row" style={HINT_FIT}>
              <input type="checkbox" checked={categories[key]} disabled={pending} aria-label={'Include ' + key} onChange={() => toggleCategory(key)} />
              <span>{CATEGORY_LABEL[key]}</span>
            </label>)}
          </div>
        </div>}
        {prepared !== null && stale && <p className="kb-hint" role="status">The selection changed since the last check. Prepare the export again.</p>}
        {current !== null && <>
          <div className="kb-field" role="group" aria-label="Estimated size">
            <span className="kb-field-label">Estimated size (the archive may be smaller once compressed)</span>
            <dl className="kb-details">
              {rows.map(row => <React.Fragment key={row.key}><dt>{row.name}</dt><dd>{row.bytes === null ? 'Left out' : attachmentSize(row.bytes)}</dd></React.Fragment>)}
              <dt><strong>Total</strong></dt><dd><strong>{attachmentSize(total)}</strong></dd>
            </dl>
          </div>
          {needsConversationConfirm && <div className="kb-notice" role="group" aria-label="Conversations are not encrypted">
            <p><strong className="kb-warning">Conversations are exported unencrypted.</strong> They can contain secrets such as tokens, keys, and private file contents. Keep the archive private.</p>
            <label className="kb-field kb-checkbox-row"><input type="checkbox" checked={confirmConversations} onChange={event => setConfirmConversations(event.target.checked)} /><span>I understand that conversations travel unencrypted</span></label>
          </div>}
          {blockedByActive && <div className="kb-error" role="alert" aria-label="Active tasks block this export">
            <strong>These tasks are active, so the export cannot start.</strong>
            <ul className="kb-batch-list">{current.active.map(task => <li key={task.taskId}><strong>{task.title}</strong> ({task.boardName}) — {task.reasons.map(reason => REASON_LABEL[reason] ?? reason).join(', ')}</li>)}</ul>
            <div className="kb-actions"><button type="button" className="kb-button" disabled={!canPrepare} onClick={() => void prepare()}>Check again</button></div>
          </div>}
          {needsDirty && <div className="kb-notice" role="group" aria-label="Uncommitted changes stay behind">
            <p>These tasks have uncommitted changes in their checkout. Only commits on the task's branch are exported; the changes are not.</p>
            <ul className="kb-batch-list">{current.dirty.map(task => <li key={task.taskId}><strong>{task.title}</strong> ({task.boardName})</li>)}</ul>
            <label className="kb-field kb-checkbox-row"><input type="checkbox" checked={confirmDirty} onChange={event => setConfirmDirty(event.target.checked)} /><span>I understand that uncommitted changes are not exported</span></label>
          </div>}
          {current.omittedPlans.length > 0 && <div className="kb-notice" role="group" aria-label="Plans left out">
            <p>These Coordination Plans are not carried, because a board they use is not exported with its tasks:</p>
            <ul className="kb-batch-list">{current.omittedPlans.map(plan => <li key={plan.planId}><strong>{plan.ownerTitle}</strong> — needs board <strong>{plan.missingBoardName}</strong></li>)}</ul>
          </div>}
          {current.advisories.length > 0 && <div className="kb-notice" role="group" aria-label="Content the archive cannot carry">
            <p>These boards carry content the archive cannot transport:</p>
            <ul className="kb-batch-list">{current.advisories.map(advisory => <li key={advisory.boardName + advisory.detail}><strong>{advisory.boardName}</strong> — {advisory.detail}</li>)}</ul>
          </div>}
        </>}
        {downloadId !== null && <div className="kb-field" role="status" aria-label="Download progress">
          {progress === null && <span className="kb-hint">The download started. Your browser saves <code>{current?.fileName ?? 'the archive'}</code> when the host finishes writing it.</span>}
          {progress !== null && progress.phase === 'finished' && <span className="kb-hint">The archive was written and is saved as <code>{current?.fileName ?? 'the archive'}</code>.</span>}
          {progress !== null && progress.phase !== 'finished' && progress.phase !== 'failed' && <>
            <span className="kb-hint">Writing the archive ({progress.phase}): {String(progress.done)} of {String(progress.total)}</span>
            <progress aria-label="Export progress" max={progress.total > 0 ? progress.total : undefined} value={fraction === null ? undefined : progress.done} />
          </>}
        </div>}
        {progress !== null && progress.phase === 'failed' && <ErrorNotice problem={{ code: 'TRANSFER_EXPORT_FAILED', message: progress.message ?? 'The export failed and the archive is incomplete. Do not import it; export again.' }} />}
        <ErrorNotice problem={error} />
      </div>
    </div>
    <div className="kb-actions kb-actions-split">
      <span className="kb-actions-start kb-hint">{pending ? 'Checking the selection…' : ''}</span>
      <div className="kb-actions-end">
        <button type="button" className="kb-button" disabled={pending} onClick={onClose}>Close</button>
        <button type="button" className="kb-button" disabled={!canPrepare} onClick={() => void prepare()}>{pending ? 'Preparing…' : 'Prepare export'}</button>
        <button type="button" className="kb-button kb-primary" disabled={!canDownload} onClick={download}>{downloading ? 'Exporting…' : 'Download archive'}</button>
      </div>
    </div>
  </Modal>;
}
