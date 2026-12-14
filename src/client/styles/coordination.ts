/** The coordination sections: the plan overview index and the member's entry gates. */
export const coordinationStyles = [
  '.dsh-kanban .kb-coordination{display:flex;flex-direction:column;gap:12px;min-width:0}',
  '.dsh-kanban .kb-coordination-header{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:6px 10px;min-width:0}',
  '.dsh-kanban .kb-coordination-title{font-size:14px;font-weight:650;line-height:1.4;margin:0;min-width:0;overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-title:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:2px;border-radius:4px}',
  '.dsh-kanban .kb-coordination-gate-title{font-size:13.5px;font-weight:650;line-height:1.4;margin:0;min-width:0;overflow-wrap:anywhere}',
  // The state word is the meaning; the chip only groups it. Hold stays neutral gray.
  '.dsh-kanban .kb-coordination-state{display:inline-flex;align-items:center;max-width:100%;padding:2px 7px;border:1px solid var(--kb-line);border-radius:999px;background:var(--kb-soft);color:var(--dsw-alias-label-secondary,currentColor);font-size:10.5px;font-weight:650;letter-spacing:.05em;text-transform:uppercase;overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-state[data-state=unconfirmed],.dsh-kanban .kb-coordination-state[data-state=invalid]{color:var(--kb-state-attention-text);border-color:color-mix(in srgb,var(--kb-state-attention) 45%,var(--kb-line))}',
  '.dsh-kanban .kb-coordination-meta{font-size:12px;line-height:1.45;margin:0;opacity:.78;overflow-wrap:anywhere}',
  // A card from another board names that board, so no row claims the plan's board is the card's.
  '.dsh-kanban .kb-coordination-board{display:inline-flex;align-items:center;max-width:100%;padding:1px 6px;border:1px solid var(--kb-line);border-radius:999px;background:var(--kb-soft);color:var(--dsw-alias-label-secondary,currentColor);font-size:10.5px;font-weight:600;overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-rows,.dsh-kanban .kb-coordination-milestones,.dsh-kanban .kb-coordination-releases,.dsh-kanban .kb-coordination-issues{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;min-width:0}',
  '.dsh-kanban .kb-coordination-row{display:flex;flex-direction:column;gap:2px;padding:7px 9px;border:1px solid var(--kb-line);border-radius:8px;font-size:12.5px;min-width:0;overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-row[data-tone=hold]{background:var(--kb-soft)}',
  '.dsh-kanban .kb-coordination-row[data-tone=issue]{border-color:color-mix(in srgb,var(--kb-state-attention) 42%,var(--kb-line))}',
  '.dsh-kanban .kb-coordination-row-title{align-self:flex-start;max-width:100%;margin:0;padding:0;border:0;background:none;color:inherit;font:inherit;font-weight:600;line-height:1.4;text-align:left;overflow-wrap:anywhere;cursor:default}',
  '.dsh-kanban .kb-coordination-row-title.is-navigable{cursor:pointer}',
  '.dsh-kanban .kb-coordination-row-title:focus-visible,.dsh-kanban .kb-coordination-milestone-title:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:2px;border-radius:4px}',
  '.dsh-kanban .kb-coordination-row-route{font-size:11.5px;line-height:1.4;opacity:.78;overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-row-reason{font-size:11.5px;line-height:1.4;overflow-wrap:anywhere}',
  // The kind says which actual request waits; it is a neutral chip, never a signal color.
  '.dsh-kanban .kb-coordination-row-kind{align-self:flex-start;padding:1px 6px;border:1px solid var(--kb-line);border-radius:999px;background:var(--kb-soft);color:var(--dsw-alias-label-secondary,currentColor);font-size:10px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;opacity:.86}',
  // Automatic-start states are distinct from holds: text first, a dashed neutral chip second.
  '.dsh-kanban .kb-coordination-auto-state{align-self:flex-start;max-width:100%;padding:1px 6px;border:1px dashed var(--kb-line);border-radius:999px;color:var(--dsw-alias-label-secondary,currentColor);font-size:10px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-auto-reason{font-size:11.5px;line-height:1.4;overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-release-origin{font-size:10.5px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-gate{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--kb-line);border-radius:9px;min-width:0}',
  '.dsh-kanban .kb-coordination-issues{font-size:12px;line-height:1.45;color:var(--kb-state-attention-text);overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-milestone{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:5px 7px;border:1px solid color-mix(in srgb,var(--kb-line) 70%,transparent);border-radius:6px;font-size:12px;min-width:0;overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-milestone[data-state=invalid]{border-color:color-mix(in srgb,var(--kb-state-attention) 42%,var(--kb-line));color:var(--kb-state-attention-text)}',
  // A reachable milestone is actionable: readable ink and a dashed edge mark it as a
  // future possibility without dimming it like disabled content.
  '.dsh-kanban .kb-coordination-milestone[data-state=reachable]{color:var(--dsw-alias-label-secondary,currentColor);border-style:dashed}',
  '.dsh-kanban .kb-coordination-milestone[data-state=missing]{opacity:.9}',
  '.dsh-kanban .kb-coordination-milestone-title{flex:1 1 150px;min-width:0;margin:0;padding:0;border:0;background:none;color:inherit;font:inherit;font-weight:600;text-align:left;overflow-wrap:anywhere;cursor:default}',
  '.dsh-kanban .kb-coordination-milestone-title.is-navigable{display:inline-flex;align-items:center;min-height:36px;padding:6px 2px;cursor:pointer;text-decoration:underline}',
  '@media (max-width: 640px){.dsh-kanban .kb-coordination-milestone-title.is-navigable{min-height:40px}}',
  '.dsh-kanban .kb-coordination-milestone-stage{font-size:11.5px;color:var(--dsw-alias-label-secondary,currentColor);overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-milestone-state{font-size:11px;font-weight:650;letter-spacing:.03em;text-transform:uppercase;flex:none}',
  '.dsh-kanban .kb-coordination-context,.dsh-kanban .kb-coordination-history{display:flex;flex-direction:column;gap:5px;min-width:0}',
  '.dsh-kanban .kb-coordination-context-label{font-size:11px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;margin:0;opacity:.7}',
  // The paragraph wraps the full authored text; it is never clipped or collapsed.
  '.dsh-kanban .kb-coordination-paragraph{margin:0;padding:8px;border-radius:7px;background:var(--kb-soft);font-size:12.5px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}',
  // A stopped plan's pending revision is visibly separate from the effective paragraph.
  '.dsh-kanban .kb-coordination-context.is-pending{padding-left:8px;border-left:2px solid color-mix(in srgb,var(--kb-state-attention) 50%,var(--kb-line))}',
  '.dsh-kanban .kb-coordination-pending{margin:0;font-size:12px;line-height:1.45;color:var(--kb-state-attention-text);overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-release{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;padding:5px 7px;border:1px solid color-mix(in srgb,var(--kb-line) 70%,transparent);border-radius:6px;font-size:12px;min-width:0}',
  '.dsh-kanban .kb-coordination-release-revision{font-weight:650}',
  '.dsh-kanban .kb-coordination-release-outcome{overflow-wrap:anywhere}',
  // Each outcome keeps its own word; the weight and slant only help scanning.
  '.dsh-kanban .kb-coordination-release[data-outcome=pending] .kb-coordination-release-outcome{font-weight:650}',
  '.dsh-kanban .kb-coordination-release[data-outcome=unconfirmed] .kb-coordination-release-outcome{color:var(--kb-state-attention-text);font-weight:650}',
  '.dsh-kanban .kb-coordination-release[data-outcome="no-turn"] .kb-coordination-release-outcome{font-style:italic}',
  '.dsh-kanban .kb-coordination-release-time{margin-left:auto;font-size:11.5px;opacity:.78;font-variant-numeric:tabular-nums}',
  '.dsh-kanban .kb-coordination-release-gate{font-size:11px;font-weight:650;letter-spacing:.03em;text-transform:uppercase;opacity:.7;overflow-wrap:anywhere}',
  // Every release keeps the paragraph frozen with it, verbatim.
  '.dsh-kanban .kb-coordination-release-paragraph{flex-basis:100%;margin:0;padding:6px 7px;border-radius:6px;background:var(--kb-soft);font-size:12px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere}',
  '.dsh-kanban .kb-coordination-release[data-orphan=true]{border-style:dashed}',
].join(String.fromCharCode(10));
