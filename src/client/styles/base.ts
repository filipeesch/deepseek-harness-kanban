/** Every selector is scoped to plugin-owned classes; native chat controls retain their host styles. */
export const baseStyles = String.raw`
.dsh-kanban{position:relative;display:flex;flex-direction:column;min-height:420px;height:100%;max-width:100%;overflow:hidden;font:inherit;color:inherit;color-scheme:inherit;--kb-surface:var(--color-background,var(--background-color,Canvas));--kb-line:color-mix(in srgb,currentColor 20%,transparent);--kb-soft:color-mix(in srgb,currentColor 5%,var(--kb-surface))}
.dsh-kanban .kb-hint{font-size:12px;opacity:.76;margin:4px 0;overflow-wrap:anywhere}
.dsh-kanban .kb-mcp-servers{display:flex;flex-direction:column;gap:6px}
.dsh-kanban .kb-mcp-choice-body{display:flex;flex-direction:column;gap:2px;min-width:0}
.dsh-kanban .kb-mcp-entries{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.dsh-kanban .kb-mcp-entries li{display:flex;align-items:center;justify-content:space-between;gap:8px;border:1px solid var(--kb-line);padding:6px 8px;border-radius:6px}
.dsh-kanban .kb-mcp-entries code{overflow-wrap:anywhere}
.dsh-kanban .kb-visually-hidden{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.dsh-kanban .kb-claim-pending{display:flex;align-items:center;gap:7px;min-height:22px;margin:6px 0;font-size:12px;opacity:.86}
.dsh-kanban .kb-claim-spinner{width:11px;height:11px;flex:none;border:2px solid color-mix(in srgb,currentColor 30%,transparent);border-top-color:currentColor;border-radius:50%;animation:kb-claim-spin 900ms linear infinite}
@keyframes kb-claim-spin{to{transform:rotate(360deg)}}
.dsh-kanban .kb-claim-notice{display:flex;flex-direction:column;gap:6px;margin:7px 0}
.dsh-kanban .kb-claim-notice .kb-actions{align-items:center;margin:0}
.dsh-kanban .kb-claim-notice .kb-error{margin:0}
.dsh-kanban .kb-claim-title{font-size:13px;font-weight:650}
.dsh-kanban .kb-toolbar,.dsh-kanban .kb-actions,.dsh-kanban .kb-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.dsh-kanban .kb-row{justify-content:space-between}.dsh-kanban .kb-actions-split{align-items:center}.dsh-kanban .kb-actions-start{flex:1 1 240px;min-width:0}.dsh-kanban .kb-actions-end{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-left:auto}
.dsh-kanban .kb-button{font:inherit;font-size:13px;color:inherit;background:var(--kb-soft);border:1px solid var(--kb-line);border-radius:7px;padding:7px 11px;cursor:pointer;line-height:1.3}.dsh-kanban .kb-button:disabled{cursor:not-allowed;opacity:.5}.dsh-kanban .kb-button:hover:not(:disabled){background:color-mix(in srgb,currentColor 10%,var(--kb-surface))}.dsh-kanban .kb-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border-color:var(--dsw-alias-button-primary-fill)}.dsh-kanban .kb-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover);border-color:var(--dsw-alias-button-primary-hover)}.dsh-kanban .kb-danger{color:var(--color-destructive,#c53030);border-color:currentColor}.dsh-kanban .kb-icon-button{font-size:20px;line-height:1;padding:5px 10px}
.dsh-kanban .kb-button:focus-visible,.dsh-kanban .kb-input:focus-visible,.dsh-kanban .kb-tab:focus-visible,.dsh-kanban .kb-hub-tab:focus-visible,.dsh-kanban .kb-board-tab:focus-visible,.dsh-kanban .kb-tab-add:focus-visible,.dsh-kanban .kb-choice input:focus-visible,.dsh-kanban .kb-closed-chip:focus-visible,.dsh-kanban .kb-closed-item:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:3px}
/* The conversation tab strip scrolls horizontally, so an outward focus ring is clipped:
   paint the keyboard focus inside the tab instead, which stays visible at the strip's
   start, on an oversized title, and against the active underline. */
.dsh-kanban .kb-agent-tabs .kb-tab:focus-visible{outline-offset:-2px}
.dsh-kanban .kb-input{box-sizing:border-box;font:inherit;font-size:13px;background:var(--kb-surface);color:inherit;border:1px solid var(--kb-line);border-radius:6px;padding:8px;min-width:0;max-width:100%}.dsh-kanban textarea.kb-input{resize:vertical;width:100%}.dsh-kanban .kb-code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.dsh-kanban .kb-field{display:flex;flex-direction:column;gap:5px;font-size:13px}.dsh-kanban .kb-field-label{font-size:12px;opacity:.78}.dsh-kanban .kb-form{display:flex;flex-direction:column;gap:14px;min-width:0}.dsh-kanban .kb-form h3{font-size:15px;margin:0}.dsh-kanban .kb-form p{margin-top:0;margin-bottom:0}.dsh-kanban .kb-fieldset{margin:0;padding:12px;border:1px solid var(--kb-line);border-radius:8px;display:flex;flex-direction:column;gap:10px}.dsh-kanban .kb-fieldset legend{padding:0 5px;font-weight:600}.dsh-kanban .kb-stub-model-select{display:flex;flex-wrap:wrap;align-items:center;gap:6px}.dsh-kanban .kb-stub-model-current{font-size:12px;opacity:.7}.dsh-kanban .kb-stub-model-trigger{font:inherit;font-size:12px;display:inline-flex;align-items:center;gap:6px;padding:4px 8px;border:1px solid var(--kb-line);border-radius:6px;background:var(--kb-surface);color:inherit;cursor:pointer}.dsh-kanban .kb-stub-model-trigger:disabled{cursor:not-allowed;opacity:.6}.dsh-kanban .kb-stub-model-menu{display:flex;flex-direction:column;gap:4px;padding:6px;border:1px solid var(--kb-line);border-radius:8px;background:var(--kb-surface);box-shadow:0 8px 24px #0002}.dsh-kanban .kb-stub-model-menu button{font:inherit;font-size:12px;text-align:left;padding:4px 8px;border:0;border-radius:5px;background:var(--kb-soft);color:inherit;cursor:pointer}.dsh-kanban .kb-choice{display:flex;align-items:flex-start;gap:8px;font-size:13px}.dsh-kanban .kb-choice input{margin-top:3px;flex-shrink:0}.dsh-kanban .kb-preset-choice>span{display:flex;flex-direction:column;gap:2px;min-width:0}
.dsh-kanban .kb-page-body{flex:1;min-height:0;overflow:auto;padding:16px 20px}.dsh-kanban .kb-page-body-flow{display:flex;flex-direction:column;overflow:hidden;padding:0}.dsh-kanban .kb-columns{display:flex;align-items:stretch;gap:14px;min-height:330px;overflow-x:auto;padding-bottom:14px}.dsh-kanban .kb-column-slot{display:flex;flex-direction:column;gap:12px;min-width:208px;width:240px;flex:0 0 240px}.dsh-kanban .kb-column{display:flex;flex-direction:column;min-height:170px;background:var(--kb-soft);border:1px solid var(--kb-line);border-radius:10px;flex:0 0 auto}.dsh-kanban .kb-column-group{border-top:3px solid var(--kb-line);padding-top:8px}.dsh-kanban .kb-group-heading{font-size:13px;text-transform:uppercase;letter-spacing:.05em;margin:0 3px}.dsh-kanban .kb-column-header{display:flex;align-items:center;justify-content:space-between;padding:12px 12px 7px}.dsh-kanban .kb-column-header h2{font-size:14px;font-weight:650;margin:0}.dsh-kanban .kb-column-header span{font-size:12px;opacity:.7}.dsh-kanban .kb-card-list{padding:5px 9px 10px;display:flex;flex-direction:column;gap:9px}
.dsh-kanban .kb-drop-restricted{border-style:dashed;border-color:color-mix(in srgb,#d69e2e 72%,CanvasText)}
.dsh-kanban .kb-dot{width:9px;height:9px;border-radius:50%;display:inline-block;border:1px solid color-mix(in srgb,currentColor 25%,transparent);flex-shrink:0;pointer-events:auto}.dsh-kanban .kb-attention-dots{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto}.dsh-kanban .kb-tab .kb-attention-dots{margin-left:6px;gap:3px}.dsh-kanban .kb-tab .kb-dot{width:7px;height:7px}.dsh-kanban .kb-blue{background:var(--kb-state-unread)}.dsh-kanban .kb-orange{background:var(--kb-state-attention)}.dsh-kanban .kb-red{background:var(--kb-state-error)}.dsh-kanban .kb-empty{padding:24px;text-align:center}.dsh-kanban .kb-empty h2{font-size:17px}.dsh-kanban .kb-empty-column{font-size:12px;opacity:.6;padding:10px;margin:0}.dsh-kanban .kb-archive{display:flex;flex-direction:column;gap:10px;max-width:780px}.dsh-kanban .kb-archive h2{font-size:18px;margin:0}
.dsh-kanban .kb-drawer{position:absolute;right:0;top:0;bottom:0;width:clamp(420px,55%,1000px);max-width:100%;display:flex;flex-direction:column;background:var(--kb-surface);border-left:1px solid var(--kb-line);box-shadow:-8px 0 28px #00000015;z-index:20}.dsh-kanban .kb-dialog-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:16px;border-bottom:1px solid var(--kb-line);flex-shrink:0}.dsh-kanban .kb-dialog-header h2{font-size:17px;font-weight:650;line-height:1.35;overflow-wrap:anywhere;margin:0}.dsh-kanban .kb-tabs{display:flex;gap:2px;overflow-x:auto;padding:0 12px;border-bottom:1px solid var(--kb-line);flex-shrink:0}.dsh-kanban .kb-tab{font:inherit;font-size:13px;background:transparent;color:inherit;border:0;border-bottom:2px solid transparent;padding:10px 11px;cursor:pointer;white-space:nowrap}.dsh-kanban .kb-tab[aria-selected=true]{border-bottom-color:var(--dsw-alias-state-business-primary,CanvasText);font-weight:600;background:var(--kb-soft)}.dsh-kanban .kb-drawer-panel{flex:1;min-height:0;overflow:auto;padding:16px}.dsh-kanban .kb-chat-panel{display:flex;flex-direction:column;padding:0}.dsh-kanban .kb-drawer-footer{padding:10px 16px;border-top:1px solid var(--kb-line);flex-shrink:0}.dsh-kanban .kb-panel{padding:16px 0;min-height:0;overflow:auto}
.dsh-kanban .kb-conversations{display:flex;flex-direction:column;min-height:180px;flex:1;overflow:hidden}.dsh-kanban .kb-session-frame{display:flex;flex-direction:column;flex:1;min-height:0}.dsh-kanban .kb-conversation-panel{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden}.dsh-kanban .kb-session-toolbar{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--kb-line);background:color-mix(in srgb,var(--kb-soft) 55%,transparent);flex-shrink:0}.dsh-kanban .kb-agent-tabs{border:0;padding:0;flex:1;gap:4px;overflow-x:auto;scrollbar-width:none}.dsh-kanban .kb-agent-tabs::-webkit-scrollbar{display:none}.dsh-kanban .kb-session-toolbar .kb-tab{padding:8px 13px;border-radius:7px 7px 0 0;min-height:34px}.dsh-kanban .kb-session-toolbar .kb-tab:hover{background:color-mix(in srgb,currentColor 6%,transparent)}.dsh-kanban .kb-session-toolbar .kb-icon-button{width:32px;height:32px;min-width:32px;padding:0;display:inline-flex;align-items:center;justify-content:center;font-size:16px;border-radius:7px;flex:0 0 32px}.dsh-kanban .kb-session-toolbar .kb-session-close{width:24px;height:24px;min-width:24px;flex:0 0 24px;padding:0;margin-right:4px}.dsh-kanban .kb-directory{padding:4px 12px}.dsh-kanban .kb-conversation-window{display:flex;flex:1;min-height:160px;flex-direction:column;overflow:hidden}.dsh-kanban .kb-conversation-window>[data-kanban-conversation-window]{display:flex;flex:1;min-height:0;flex-direction:column}
.dsh-kanban .kb-preset-cards{display:flex;flex:1;min-height:0;flex-direction:column;gap:12px;padding:20px;overflow:auto}.dsh-kanban .kb-preset-cards-header{display:flex;align-items:center;justify-content:space-between;gap:12px;flex:none}.dsh-kanban .kb-preset-cards-header h3{font-size:15px;font-weight:650;margin:0}.dsh-kanban .kb-preset-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px;width:100%;max-width:760px;margin:auto;align-content:center}.dsh-kanban .kb-preset-card{display:flex;flex-direction:column;align-items:flex-start;gap:4px;text-align:left;font:inherit;font-size:13px;color:inherit;background:var(--kb-soft);border:1px solid var(--kb-line);border-radius:10px;padding:12px;cursor:pointer;min-width:0}.dsh-kanban .kb-preset-card:hover:not(:disabled){border-color:var(--dsw-alias-state-business-primary,CanvasText);background:color-mix(in srgb,currentColor 6%,var(--kb-soft))}.dsh-kanban .kb-preset-card:disabled{cursor:not-allowed;opacity:.5}.dsh-kanban .kb-preset-card.is-default{border-color:var(--dsw-alias-state-business-primary,CanvasText);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,currentColor) 8%,var(--kb-soft))}.dsh-kanban .kb-preset-card-badge{font-size:10px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;opacity:.85;border:1px solid currentColor;border-radius:999px;padding:2px 6px;margin-top:2px}.dsh-kanban .kb-preset-card-name{font-weight:600;overflow-wrap:anywhere}.dsh-kanban .kb-preset-card-description{font-size:12px;opacity:.76;overflow-wrap:anywhere}.dsh-kanban .kb-preset-cards .kb-error{margin:0}
.dsh-kanban .kb-tab-item{display:inline-flex;align-items:center;gap:2px;flex:0 0 auto;border-bottom:2px solid transparent;border-radius:7px 7px 0 0}.dsh-kanban .kb-tab-item[data-active=true]{border-bottom-color:var(--dsw-alias-state-business-primary,CanvasText);background:var(--kb-soft)}.dsh-kanban .kb-session-toolbar .kb-tab[aria-selected=true]{border-bottom-color:transparent;background:transparent}
.dsh-kanban .kb-session-close{width:24px;height:24px;min-width:24px;padding:0;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;flex:0 0 24px}
.dsh-kanban .kb-popover-anchor,.dsh-kanban .kb-closed-anchor{position:relative;display:inline-flex;flex:0 0 auto}
/* A popover belongs to its caller's layer: above the board content, which tops out at 8, and
   below the task drawer at 20, so other components may still overlap it. A popover anchored
   inside the drawer rides the drawer's own layer and stays above that drawer's content. */
.dsh-kanban .kb-popover{position:absolute;top:calc(100% + 6px);z-index:10}
.dsh-kanban .kb-popover.is-end{right:0}.dsh-kanban .kb-popover.is-start{left:0}
.dsh-kanban .kb-closed-chip{display:inline-flex;align-items:center;gap:4px;font:inherit;font-size:11.5px;line-height:1;color:inherit;background:transparent;border:1px solid var(--kb-line);border-radius:999px;padding:5px 7px;cursor:pointer;opacity:.78;flex:0 0 auto}
.dsh-kanban .kb-closed-chip:hover:not(:disabled){opacity:1;background:color-mix(in srgb,currentColor 7%,transparent)}
.dsh-kanban .kb-closed-chip:disabled{cursor:not-allowed;opacity:.45}
.dsh-kanban .kb-closed-chip-count{font-variant-numeric:tabular-nums}
.dsh-kanban .kb-closed-popover{width:min(260px,calc(100vw - 48px));max-height:min(280px,50vh);display:flex;flex-direction:column;gap:6px;padding:10px;background:var(--kb-surface);border:1px solid var(--kb-line);border-radius:10px;box-shadow:0 12px 32px #0003}
.dsh-kanban .kb-closed-title{font-size:11px;text-transform:uppercase;letter-spacing:.04em;opacity:.7;margin:0 2px 2px}
.dsh-kanban .kb-closed-list{display:flex;flex-direction:column;gap:2px;overflow:auto;min-height:0}
.dsh-kanban .kb-closed-item{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;font:inherit;font-size:12.5px;text-align:left;color:inherit;background:transparent;border:0;border-radius:6px;padding:7px 8px;cursor:pointer;overflow-wrap:anywhere}
.dsh-kanban .kb-closed-item:hover:not(:disabled):not([aria-disabled=true]){background:color-mix(in srgb,currentColor 8%,transparent)}
.dsh-kanban .kb-closed-item:disabled,.dsh-kanban .kb-closed-item[aria-disabled=true]{cursor:not-allowed;opacity:.5}
.dsh-kanban .kb-closed-item-title{min-width:0;overflow-wrap:anywhere}
.dsh-kanban .kb-closed-item-icon{opacity:.55;flex:0 0 auto}
.dsh-kanban .kb-closed-popover .kb-error{margin:2px 0 0}
.dsh-kanban .kb-notice,.dsh-kanban .kb-operation{margin:10px 12px;padding:12px;border:1px solid #d69e2e;border-radius:8px;background:color-mix(in srgb,#d69e2e 10%,var(--kb-surface));font-size:13px;flex-shrink:0}.dsh-kanban .kb-notice p{margin:7px 0}.dsh-kanban .kb-operation p{margin-top:0}
.dsh-kanban .kb-drawer-autorun{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:10px 12px;padding:10px 12px;border:1px solid var(--kb-line);border-radius:8px;background:var(--kb-soft);font-size:12.5px;flex-shrink:0}.dsh-kanban .kb-drawer-autorun p{margin:0;display:flex;flex-direction:column;gap:3px;min-width:0;overflow-wrap:anywhere}.dsh-kanban .kb-drawer-autorun-sending{border-color:color-mix(in srgb,var(--kb-state-running) 45%,var(--kb-line))}.dsh-kanban .kb-drawer-autorun-failed{border-color:#c53030;background:color-mix(in srgb,#c53030 7%,var(--kb-surface))}.dsh-kanban .kb-drawer-autorun .kb-button{flex:0 0 auto}
.dsh-kanban .kb-task-context-fallback{margin:8px 0;border:1px solid var(--kb-line);border-radius:8px;background:var(--kb-soft);font-size:12.5px}.dsh-kanban .kb-task-context-fallback summary{display:flex;align-items:center;gap:8px;padding:8px 10px;cursor:pointer}.dsh-kanban .kb-task-context-fallback-body{margin:0;padding:0 10px 10px;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:12.5px;max-height:180px;overflow:auto}
.dsh-kanban .kb-stage-context-fallback{margin:8px 0;border:1px solid var(--kb-line);border-radius:8px;background:var(--kb-soft);font-size:12.5px}.dsh-kanban .kb-stage-context-fallback summary{padding:8px 10px;cursor:pointer}.dsh-kanban .kb-stage-context-fallback-body{margin:0;padding:0 10px 10px;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:12.5px;max-height:180px;overflow:auto}
.dsh-kanban .kb-error{display:flex;flex-direction:column;gap:4px;padding:10px 12px;margin:7px 0;border:1px solid #c53030;border-radius:6px;background:color-mix(in srgb,#c53030 7%,var(--kb-surface));font-size:13px;overflow-wrap:anywhere}.dsh-kanban .kb-error strong{font-size:11px}.dsh-kanban .kb-warning{font-weight:600;color:var(--color-destructive,#c53030)}.dsh-kanban .kb-notice .kb-warning{color:inherit;text-decoration:underline;text-decoration-color:#d69e2e;text-underline-offset:3px}
.dsh-kanban .kb-model-notice{display:flex;flex-direction:column;gap:4px;padding:10px 12px;margin:7px 0;border:1px solid var(--kb-line);border-radius:6px;background:var(--kb-soft);font-size:12.5px;overflow-wrap:anywhere}.dsh-kanban .kb-model-notice strong{font-size:11px}.dsh-kanban .kb-model-notice-body{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px}.dsh-kanban .kb-model-notice p{margin:0;flex:1 1 200px;min-width:0}.dsh-kanban .kb-model-notice .kb-button{flex:0 0 auto}

.dsh-kanban .kb-model-trigger{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;text-align:left;cursor:pointer}.dsh-kanban .kb-model-trigger-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsh-kanban .kb-model-trigger svg{flex:0 0 auto;opacity:.7;transition:transform .12s ease;transform:rotate(90deg)}.dsh-kanban .kb-model-trigger[aria-expanded="true"] svg{transform:rotate(-90deg)}.dsh-kanban .kb-model-trigger[aria-expanded="true"]{border-color:color-mix(in srgb,currentColor 40%,transparent)}.dsh-kanban .kb-model-popover{box-sizing:border-box;width:min(380px,calc(100vw - 48px));display:flex;flex-direction:column;gap:8px;padding:10px;background:var(--kb-surface);border:1px solid var(--kb-line);border-radius:10px;box-shadow:0 12px 32px #0003}.dsh-kanban .kb-model-list{display:flex;flex-direction:column;gap:1px;max-height:min(320px,50vh);overflow-y:auto}.dsh-kanban .kb-model-group{display:flex;flex-direction:column;gap:1px}.dsh-kanban .kb-model-group-label{margin:6px 0 2px;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;opacity:.65}.dsh-kanban .kb-model-option{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:7px 8px;border:1px solid transparent;border-radius:6px;background:none;color:inherit;font:inherit;font-size:13px;text-align:left;cursor:pointer}.dsh-kanban .kb-model-option-text{display:flex;flex-direction:column;gap:1px;min-width:0}.dsh-kanban .kb-model-option-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsh-kanban .kb-model-option-detail{font-size:11.5px;opacity:.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dsh-kanban .kb-model-option.is-active{background:var(--kb-soft);border-color:var(--kb-line)}.dsh-kanban .kb-model-option.is-current .kb-model-option-label{font-weight:600}.dsh-kanban .kb-model-footer{display:flex;justify-content:flex-end}
.dsh-kanban .kb-status-stack{display:flex;flex-direction:column;gap:8px;padding:10px 12px 0;flex-shrink:0}
.dsh-kanban .kb-status-stack .kb-operation{margin:0}
.dsh-kanban .kb-operation-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.dsh-kanban .kb-operation-heading p{margin:0}
.dsh-kanban .kb-operation-failed{border-color:color-mix(in srgb,#c53030 40%,transparent);background:color-mix(in srgb,#c53030 8%,var(--kb-surface))}
.dsh-kanban .kb-operation-facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 10px;margin:8px 0;font-size:12px}
.dsh-kanban .kb-operation-facts div{display:contents}
.dsh-kanban .kb-operation-facts dt{opacity:.66;font-weight:600}
.dsh-kanban .kb-operation-facts dd{margin:0;overflow-wrap:anywhere}
.dsh-kanban .kb-operation-facts code{white-space:pre-wrap;overflow-wrap:anywhere}
.dsh-kanban .kb-destructive-dialog{display:flex;flex-direction:column;gap:14px;min-width:0}
.dsh-kanban .kb-transition-dialog{display:flex;flex-direction:column;gap:14px;min-width:0}
.dsh-kanban .kb-preparation{display:flex;flex-direction:column;gap:12px;min-width:0}
.dsh-kanban .kb-preparation-identity{display:flex;flex-direction:column;gap:4px;font-size:13px;margin:0}
.dsh-kanban .kb-preparation-model{display:flex;align-items:center;min-height:28px;flex-wrap:wrap;gap:8px}
.dsh-kanban .kb-preparation p{margin:0}
.dsh-kanban .kb-transition-identity{display:flex;flex-direction:column;gap:4px;font-size:13px}
.dsh-kanban .kb-destructive-identity{display:flex;flex-direction:column;gap:4px;font-size:13px}
.dsh-kanban .kb-destructive-identity code{overflow-wrap:anywhere;white-space:pre-wrap}
.dsh-kanban .kb-consequence-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:9px;font-size:13px;line-height:1.5}
.dsh-kanban .kb-consequence-list>li{border-left:3px solid var(--kb-line);padding-left:10px}
.dsh-kanban .kb-consequence-list code{white-space:pre-wrap;overflow-wrap:anywhere}
.dsh-kanban .kb-unclaimed-list{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:5px;font-size:12px}
.dsh-kanban .kb-problem-details{font-size:12px}
.dsh-kanban .kb-problem-details summary{cursor:pointer;opacity:.8}
.dsh-kanban .kb-problem-facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 10px;margin:7px 0 0}
.dsh-kanban .kb-problem-facts div{display:contents}
.dsh-kanban .kb-problem-facts dt{opacity:.66;font-weight:600}
.dsh-kanban .kb-problem-facts dd{margin:0;overflow-wrap:anywhere}
.dsh-kanban .kb-problem-facts code{white-space:pre-wrap;overflow-wrap:anywhere}
.dsh-kanban .kb-backdrop{position:fixed;inset:0;z-index:1000;background:#0007;display:flex;align-items:center;justify-content:center;padding:20px}.dsh-kanban .kb-dialog{display:flex;flex-direction:column;width:min(680px,100%);max-height:90vh;overflow:auto;background:var(--kb-surface);color:inherit;border:1px solid var(--kb-line);border-radius:12px;box-shadow:0 16px 64px #0005;padding:0 20px 20px;outline:none}.dsh-kanban .kb-dialog-wide{width:min(1100px,100%);max-height:92vh}.dsh-kanban .kb-dialog-settings{width:min(960px,100%)}.dsh-kanban .kb-dialog-settings-wide{width:min(1320px,calc(100vw - 48px))}.dsh-kanban .kb-dialog-settings,.dsh-kanban .kb-dialog-settings-wide{height:min(820px,86vh);max-height:92vh;overflow:hidden}.dsh-kanban .kb-dialog-settings>.kb-panel{flex:1 1 auto;min-height:0;overflow:auto;padding:16px 0}.dsh-kanban .kb-board-settings{flex:1 1 auto;min-height:0}.dsh-kanban .kb-board-settings>.kb-board-panel{flex:1 1 auto;min-height:0;overflow:auto;padding-top:14px}.dsh-kanban .kb-dialog-parameters{width:min(920px,100%);max-height:92vh}.dsh-kanban .kb-dialog-parameters .kb-dialog-header{position:sticky;top:0;z-index:1;background:var(--kb-surface)}.dsh-kanban .kb-dialog-parameters .kb-script-parameter-list{display:flex;flex-direction:column;gap:10px;max-height:min(52vh,520px);overflow:auto;padding-right:4px}.dsh-kanban .kb-dialog-parameters .kb-script-parameter-name{font-weight:600;overflow-wrap:anywhere}.dsh-kanban .kb-dialog-parameters .kb-script-parameter-value{min-height:64px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;line-height:1.4}.dsh-kanban .kb-dialog-parameters .kb-actions{position:sticky;bottom:0;padding-top:10px;background:var(--kb-surface)}.dsh-kanban .kb-dialog-header{padding:16px 0;margin-bottom:16px}.dsh-kanban .kb-details{display:grid;grid-template-columns:minmax(90px,auto) minmax(0,1fr);gap:7px 12px;font-size:12px;margin:0}.dsh-kanban .kb-details dt{opacity:.7}.dsh-kanban .kb-details dd{margin:0;overflow-wrap:anywhere}.dsh-kanban .kb-details code,.dsh-kanban .kb-form>code{white-space:pre-wrap;overflow-wrap:anywhere}.dsh-kanban .kb-project-list,.dsh-kanban .kb-note-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}.dsh-kanban .kb-project-list li{display:flex;flex-wrap:wrap;gap:8px;align-items:center;border:1px solid var(--kb-line);padding:10px;border-radius:7px}.dsh-kanban .kb-project-list li .kb-hint{flex:1}.dsh-kanban .kb-project-list li .kb-inline-confirm{flex-basis:100%}.dsh-kanban .kb-board-list li{flex-wrap:wrap}.dsh-kanban .kb-board-list li>strong{flex:1 1 220px;min-width:0;overflow-wrap:anywhere}.dsh-kanban .kb-checkbox-row{display:flex;flex-direction:row;flex:1 1 220px;align-items:center;justify-content:flex-start;gap:8px;min-width:0;cursor:pointer}.dsh-kanban .kb-checkbox-row strong{min-width:0;overflow-wrap:anywhere}.dsh-kanban .kb-checkbox-row input{flex:none;margin:0}.dsh-kanban .kb-board-row-actions{display:flex;align-items:center;gap:8px;margin-left:auto}.dsh-kanban .kb-badge{font-size:11px;line-height:1;padding:3px 6px;border-radius:999px;border:1px solid var(--kb-line);background:var(--kb-soft);white-space:nowrap}.dsh-kanban .kb-badge-git{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}.dsh-kanban .kb-danger-zone{margin-top:6px;padding-top:14px;border-top:1px solid var(--kb-line);display:flex;flex-direction:column;gap:8px}.dsh-kanban .kb-danger-zone h3{color:var(--color-destructive,#c53030)}.dsh-kanban .kb-detection{display:flex;flex-direction:column;gap:4px;padding:10px;border:1px solid var(--kb-line);border-radius:8px;background:var(--kb-soft)}.dsh-kanban .kb-detection code{overflow-wrap:anywhere}.dsh-kanban .kb-detection-folder{border-style:dashed}.dsh-kanban .kb-input-row{display:flex;align-items:center;gap:6px;min-width:0}.dsh-kanban .kb-input-row .kb-input{flex:1;min-width:0}.dsh-kanban .kb-note{padding:12px;border:1px solid var(--kb-line);border-radius:8px}.dsh-kanban .kb-markdown{font-size:13px;line-height:1.6;overflow-wrap:anywhere;min-width:0}.dsh-kanban .kb-markdown :where(h1,h2,h3){font-size:1.1em;margin:.7em 0}.dsh-kanban .kb-markdown :where(p,ul,ol,pre){margin:0 0 .7em}.dsh-kanban .kb-markdown pre{overflow:auto;background:var(--kb-soft);padding:8px;border-radius:5px}.dsh-kanban .kb-markdown a{color:LinkText;text-decoration:underline}.dsh-kanban .kb-instruction{padding:10px;background:var(--kb-soft);border-radius:8px}.dsh-kanban .kb-instruction h3{margin-bottom:8px}
.dsh-kanban .kb-column-create{padding:0 9px 8px}
.dsh-kanban .kb-column-create .kb-button{display:inline-flex;align-items:center;gap:5px;width:100%;justify-content:center}
.dsh-kanban .kb-card-list{position:relative}
.dsh-kanban .kb-drop-indicator{position:absolute;left:0;right:0;height:2px;background:var(--dsw-alias-state-business-primary,CanvasText);border-radius:2px;pointer-events:none;z-index:10}
.dsh-kanban .kb-drop-indicator-restricted{height:3px;border-radius:0;background:repeating-linear-gradient(90deg,color-mix(in srgb,#d69e2e 72%,CanvasText) 0 6px,transparent 6px 10px)}
.dsh-kanban .kb-selection-count{font-size:13px;font-weight:600;padding:0 4px}
.dsh-kanban .kb-batch-list{max-height:220px;overflow:auto;margin:0;padding-left:20px;font-size:13px}
.dsh-kanban .kb-batch-list li{margin:3px 0;overflow-wrap:anywhere}
.dsh-kanban .kb-destructive-notice{display:flex;flex-direction:column;gap:8px;margin:8px 0;padding:10px 14px;border:1px solid var(--kb-line);border-radius:8px;background:var(--kb-soft);font-size:13px}
.dsh-kanban .kb-notice-group{display:flex;flex-direction:column;gap:6px}
.dsh-kanban .kb-notice-group + .kb-notice-group{margin-top:8px;padding-top:8px;border-top:1px solid var(--kb-line)}
.dsh-kanban .kb-notice-group-header{display:flex;align-items:center;justify-content:space-between;gap:10px}
.dsh-kanban .kb-notice-group-header strong{font-size:13px}
.dsh-kanban .kb-notice-group-hint{margin:2px 0 0}
.dsh-kanban .kb-notice-row-dismissible{padding:5px 6px;margin:0 -6px;border-radius:6px}
.dsh-kanban .kb-notice-row-dismissible:hover{background:color-mix(in srgb,currentColor 6%,transparent)}
.dsh-kanban .kb-notice-row-dismissible:has(.kb-dismiss-button:focus-visible){background:color-mix(in srgb,currentColor 6%,transparent)}
.dsh-kanban .kb-notice-row{display:flex;align-items:flex-start;gap:10px}
.dsh-kanban .kb-notice-row-failure{border-left:3px solid var(--color-destructive,#c53030);padding-left:10px}
.dsh-kanban .kb-notice-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}
.dsh-kanban .kb-notice-title{font-size:13px;font-weight:650;overflow-wrap:anywhere}
.dsh-kanban .kb-notice-message{margin:0;line-height:1.45;overflow-wrap:anywhere}
.dsh-kanban .kb-notice-message code{overflow-wrap:anywhere}
.dsh-kanban .kb-notice-row .kb-actions{flex-wrap:wrap;gap:6px}
.dsh-kanban .kb-notice-row .kb-batch-list{max-height:120px}
.dsh-kanban .kb-notice-failures{display:flex;flex-direction:column;gap:8px;margin:8px 0}
.dsh-kanban .kb-dismiss-button{flex:none;width:28px;height:28px;min-width:28px;padding:0;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:7px;background:transparent;color:inherit;cursor:pointer;opacity:.7}
.dsh-kanban .kb-dismiss-button:hover{opacity:1;background:color-mix(in srgb,currentColor 10%,transparent)}
.dsh-kanban .kb-dismiss-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:2px;opacity:1}
.dsh-kanban .kb-page-body:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:-2px}
.dsh-kanban .kb-link-button{padding:0;border:0;background:none;color:inherit;font:inherit;text-decoration:underline;cursor:pointer}
.dsh-kanban .kb-link-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:2px}
.dsh-kanban .kb-stage-option-restricted{color:var(--dsw-alias-label-secondary,CanvasText)}
.dsh-kanban .kb-drawer-resize{position:absolute;left:-4px;top:0;bottom:0;width:8px;cursor:col-resize;z-index:2;background:transparent;border-radius:4px}
.dsh-kanban .kb-drawer-resize:hover,.dsh-kanban .kb-drawer-resize:focus-visible{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,CanvasText) 45%,transparent);outline:none}
.dsh-kanban .kb-info-read{display:flex;flex-direction:column;gap:10px;font-size:13px;line-height:1.6}
.dsh-kanban .kb-info-read h3{font-size:15px;margin:0}
.dsh-kanban .kb-tab-input{width:130px;font-size:12px;padding:4px 6px;margin:4px 2px}
.dsh-kanban .kb-git{display:flex;flex-direction:column;gap:14px;min-width:0}
.dsh-kanban .kb-git .kb-notice{margin:0}
.dsh-kanban .kb-git-card{border:1px solid var(--kb-line);border-radius:10px;background:var(--kb-surface);overflow:hidden;min-width:0}
.dsh-kanban .kb-git-card-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 14px;border-bottom:1px solid var(--kb-line);background:var(--kb-soft)}
.dsh-kanban .kb-git-heading{display:flex;align-items:center;gap:10px;min-width:0}
.dsh-kanban .kb-git-heading h3{font-size:14px;font-weight:650;margin:0}
.dsh-kanban .kb-git-card-body{display:flex;flex-direction:column;gap:12px;padding:14px;min-width:0}
.dsh-kanban .kb-git-progress{font-size:13px;font-weight:600;margin:0}
.dsh-kanban .kb-git-card-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.dsh-kanban .kb-button-subtle{background:transparent;border-color:transparent;color:inherit;opacity:.72;padding:5px 7px;font-size:12px}
.dsh-kanban .kb-button-subtle:hover:not(:disabled){opacity:1;background:color-mix(in srgb,currentColor 8%,transparent)}
.dsh-kanban .kb-button-danger-quiet{background:color-mix(in srgb,#c53030 7%,transparent);border:1px solid color-mix(in srgb,#c53030 32%,transparent);color:#b42318;padding:6px 10px;font-size:12px;font-weight:600}
.dsh-kanban .kb-button-danger-quiet:hover:not(:disabled){background:color-mix(in srgb,#c53030 14%,transparent);border-color:color-mix(in srgb,#c53030 48%,transparent)}
.dsh-kanban .kb-status{display:inline-flex;align-items:center;gap:6px;border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:999px;padding:2px 8px;font-size:10.5px;font-weight:600;letter-spacing:.03em;text-transform:uppercase;white-space:nowrap;opacity:.9}
.dsh-kanban .kb-status-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:0 0 6px}
.dsh-kanban .kb-status-ready{color:#2f855a;background:color-mix(in srgb,#38a169 10%,transparent);border-color:color-mix(in srgb,#38a169 35%,transparent)}
.dsh-kanban .kb-status-creating{color:#b7791f;background:color-mix(in srgb,#d69e2e 10%,transparent);border-color:color-mix(in srgb,#d69e2e 35%,transparent)}
.dsh-kanban .kb-status-error{color:#c53030;background:color-mix(in srgb,#c53030 10%,transparent);border-color:color-mix(in srgb,#c53030 35%,transparent)}
.dsh-kanban .kb-status-none{opacity:.62}
.dsh-kanban .kb-property-list{display:flex;flex-direction:column;margin:0;border:1px solid var(--kb-line);border-radius:8px;overflow:hidden}
.dsh-kanban .kb-property{display:grid;grid-template-columns:minmax(92px,128px) minmax(0,1fr);gap:12px;align-items:start;padding:9px 12px;border-top:1px solid var(--kb-line);min-width:0}
.dsh-kanban .kb-property:first-child{border-top:0}
.dsh-kanban .kb-property dt{font-size:10.5px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;opacity:.62;padding-top:2px;margin:0}
.dsh-kanban .kb-property dd{margin:0;font-size:12.5px;line-height:1.5;min-width:0;overflow-wrap:anywhere}
.dsh-kanban .kb-property dd code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.dsh-kanban .kb-property-path code{word-break:break-all}
.dsh-kanban .kb-inline-confirm{display:flex;flex-direction:column;gap:9px;border:1px solid color-mix(in srgb,#c53030 40%,transparent);border-radius:8px;background:color-mix(in srgb,#c53030 8%,var(--kb-surface));padding:11px 12px;font-size:12.5px;line-height:1.5}
.dsh-kanban .kb-inline-confirm p{margin:0}
.dsh-kanban .kb-inline-confirm code{white-space:pre-wrap;overflow-wrap:anywhere}
.dsh-kanban .kb-segmented{display:inline-flex;align-self:flex-start;border:1px solid var(--kb-line);border-radius:7px;overflow:hidden;background:var(--kb-soft)}
.dsh-kanban .kb-segment{font:inherit;font-size:12px;color:inherit;background:transparent;border:0;border-left:1px solid var(--kb-line);padding:6px 10px;cursor:pointer;opacity:.7}
.dsh-kanban .kb-segment:first-child{border-left:0}
.dsh-kanban .kb-segment:first-child{border-left:0}.dsh-kanban .kb-segment.is-active{background:var(--kb-surface);opacity:1;font-weight:600;box-shadow:inset 0 0 0 1px var(--kb-line)}
.dsh-kanban .kb-segment:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:-2px}
.dsh-kanban .kb-callout{display:flex;flex-direction:column;gap:4px;border:1px solid var(--kb-line);border-radius:8px;padding:10px 12px;font-size:12.5px}
.dsh-kanban .kb-callout p{margin:0}
.dsh-kanban .kb-callout-danger{border-color:color-mix(in srgb,#c53030 40%,transparent);background:color-mix(in srgb,#c53030 8%,var(--kb-surface))}
.dsh-kanban .kb-git .kb-fieldset{background:var(--kb-soft);border-color:var(--kb-line);padding:12px}
.dsh-kanban .kb-git .kb-fieldset legend{font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;opacity:.7}
.dsh-kanban .kb-details-card>summary{display:flex;align-items:center;gap:8px;padding:11px 14px;cursor:pointer;font-size:13px;font-weight:600;list-style:none;background:var(--kb-soft)}
.dsh-kanban .kb-details-card>summary::-webkit-details-marker{display:none}
.dsh-kanban .kb-details-card>summary::after{content:'▸';margin-left:auto;opacity:.55;transition:transform .12s ease}
.dsh-kanban .kb-details-card[open]>summary::after{transform:rotate(90deg)}
.dsh-kanban .kb-details-hint{font-size:11px;font-weight:400;opacity:.58;margin-left:2px}
.dsh-kanban .kb-details-body{display:flex;flex-direction:column;gap:10px;padding:0 14px 14px}
.dsh-kanban .kb-details-body .kb-property-list{border-left:0;border-right:0;border-bottom:0;border-radius:0}
.dsh-kanban .kb-git-card>.kb-error{margin:0 14px 14px;max-height:190px;overflow:auto}
.dsh-kanban .kb-git .kb-error{max-height:190px;overflow:auto}
.dsh-kanban .kb-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
@media(max-width:760px){.dsh-kanban .kb-page-body.kb-page-body-flow{padding:0}.dsh-kanban .kb-dialog-wide,.dsh-kanban .kb-dialog-parameters,.dsh-kanban .kb-dialog-settings,.dsh-kanban .kb-dialog-settings-wide,.dsh-kanban .kb-dialog-stage{width:100%}.dsh-kanban .kb-workflow-surface{height:50vh;min-height:260px}.dsh-kanban .kb-page-body{padding:12px}.dsh-kanban .kb-drawer{width:100%;min-width:0}.dsh-kanban .kb-backdrop{padding:8px}.dsh-kanban .kb-dialog{max-height:96vh;padding:0 12px 12px}}

@keyframes kb-drawer-enter{from{opacity:0;transform:translateX(24px)}to{opacity:1;transform:none}}
@keyframes kb-drawer-exit{from{opacity:1;transform:none}to{opacity:0;transform:translateX(24px)}}
.dsh-kanban .kb-drawer[data-entering=true]{animation:kb-drawer-enter 180ms cubic-bezier(.2,0,0,1)}
.dsh-kanban .kb-drawer[data-closing=true]{animation:kb-drawer-exit 180ms ease-in forwards;pointer-events:none}
.dsh-kanban .kb-workflow-editor-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.dsh-kanban .kb-workflow-editor-head h3{margin:0}
.dsh-kanban .kb-workflow-actions{position:sticky;bottom:0;z-index:2;padding:10px 0 4px;background:var(--kb-surface);border-top:1px solid var(--kb-line)}
.dsh-kanban .kb-editor-status{flex:none;border:1px solid var(--kb-line);border-radius:999px;padding:2px 8px;font-size:11px;font-weight:600;white-space:nowrap;opacity:.8}
.dsh-kanban .kb-editor-status.is-valid{color:#2f855a;border-color:color-mix(in srgb,#38a169 40%,transparent);background:color-mix(in srgb,#38a169 8%,transparent)}
.dsh-kanban .kb-editor-status.is-invalid{color:#c53030;border-color:color-mix(in srgb,#c53030 40%,transparent);background:color-mix(in srgb,#c53030 8%,transparent)}
.dsh-kanban .kb-editor-status.is-checking{opacity:.6}
.dsh-kanban .kb-workflow-surface{position:relative;flex:0 0 auto;height:clamp(360px,55vh,720px);min-height:240px;max-height:80vh;border:1px solid var(--kb-line);border-radius:8px;background:var(--kb-surface);overflow:hidden;resize:vertical}
.dsh-kanban .kb-workflow-surface.is-maximized{height:74vh;max-height:86vh}
.dsh-kanban .kb-workflow-surface .kb-code-editor,.dsh-kanban .kb-workflow-surface .cm-editor{height:100%}
.dsh-kanban .kb-workflow-surface .cm-editor.cm-focused{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:-2px}
.dsh-kanban .kb-workflow-surface .kb-code-editor.is-read-only{opacity:.7}
.dsh-kanban .kb-editor-maximize{position:absolute;top:6px;right:8px;z-index:5;font-size:11px;padding:3px 7px;background:color-mix(in srgb,var(--kb-surface) 88%,transparent)}
.dsh-kanban .kb-issues{display:flex;flex-direction:column;gap:4px;margin:0;padding:8px 10px;max-height:150px;overflow:auto;border:1px solid color-mix(in srgb,#c53030 35%,var(--kb-line));border-radius:7px;background:color-mix(in srgb,#c53030 6%,var(--kb-surface));font-size:12px;line-height:1.45}
.dsh-kanban .kb-issues code{font-size:10.5px;font-weight:700;margin-right:5px;color:#c53030}
.dsh-kanban .kb-dialog-header-actions{display:flex;align-items:center;gap:6px;flex-shrink:0}
.dsh-kanban .kb-note-card{display:flex;flex-direction:column;gap:8px;align-items:flex-start;min-width:0}
.dsh-kanban .kb-note-tag-chips{display:flex;flex-wrap:wrap;gap:6px;list-style:none;margin:0;padding:0}
.dsh-kanban .kb-tag{display:inline-flex;align-items:center;gap:4px;font-size:11px;line-height:1;padding:3px 8px;border-radius:999px;border:1px solid var(--kb-line);background:var(--kb-soft);color:inherit;white-space:nowrap}
.dsh-kanban .kb-tag-filter{cursor:pointer;font:inherit;font-size:11px;line-height:1;padding:4px 9px}
.dsh-kanban .kb-tag-filter:hover{background:color-mix(in srgb,currentColor 8%,var(--kb-surface))}
.dsh-kanban .kb-tag-filter[aria-pressed=true]{border-color:var(--dsw-alias-state-business-primary,CanvasText);background:var(--kb-surface);font-weight:650}/* A pressed choice keeps the primary button readable: only its ring and weight change. */
.dsh-kanban .kb-button[aria-pressed=true]{border-color:var(--dsw-alias-state-business-primary,CanvasText);font-weight:650;box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary,CanvasText)}
.dsh-kanban .kb-button[aria-pressed=true]:not(.kb-primary){background:var(--kb-soft)}.dsh-kanban .kb-policy-actions{flex-wrap:wrap;gap:8px}.dsh-kanban .kb-policy-actions .kb-button{flex:0 1 auto;white-space:nowrap}.dsh-kanban .kb-copy-name{flex:1 1 260px;min-width:200px}
.dsh-kanban .kb-tag-remove{font:inherit;font-size:13px;line-height:1;background:transparent;border:0;color:inherit;cursor:pointer;padding:0 0 0 2px;opacity:.7}
.dsh-kanban .kb-tag-remove:hover:not(:disabled){opacity:1}
.dsh-kanban .kb-tag-remove:disabled{cursor:not-allowed}
.dsh-kanban .kb-tag:focus-visible,.dsh-kanban .kb-tag-remove:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:2px}
.dsh-kanban .kb-tag-bar{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 4px}
.dsh-kanban .kb-note-preview{max-height:250px;overflow:hidden;min-width:0;width:100%;mask-image:linear-gradient(to bottom,#000 82%,transparent)}
.dsh-kanban .kb-note-preview-full{max-height:none;overflow:visible;mask-image:none;border:1px solid var(--kb-line);border-radius:8px;padding:10px}
.dsh-kanban .kb-note-card-footer{display:flex;justify-content:flex-end;width:100%}
.dsh-kanban .kb-note-editor-tabs{margin:0 -20px 12px}
.dsh-kanban .kb-note-editor-panel{min-height:180px}
.dsh-kanban .kb-note-editor-panel .kb-note-preview-full{min-height:180px}
@media(prefers-reduced-motion:reduce){.dsh-kanban .kb-drawer[data-entering=true],.dsh-kanban .kb-drawer[data-closing=true]{animation:none}}
`;
