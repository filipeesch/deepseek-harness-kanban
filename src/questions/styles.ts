import { attachmentCss } from '../attachments/styles.js';

/**
 * Question strip styles. Every colour, radius, and focus ring comes from the
 * host theme tokens, so the strip follows light and dark appearance without a
 * second palette. Selectors stay scoped to the plugin's kq- classes, and the
 * shared attachment controls arrive with their own ka- styles.
 */
export const questionCss = String.raw`
.kq-strip{box-sizing:border-box;display:flex;flex-direction:column;flex:none;width:calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));max-width:calc(var(--dsh-composer-card-max-width) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));margin:0 auto;min-width:0;overflow:hidden;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu,Canvas);color:var(--dsw-alias-label-primary,inherit);font:inherit;color-scheme:inherit;box-shadow:var(--dsw-elevation-panel,none);max-height:var(--kb-dock-budget,none)}
.kq-strip[hidden]{display:none}

.kq-header{display:flex;align-items:center;gap:8px;flex:none;width:100%;min-width:0;min-height:34px;padding:5px 12px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.kq-header:hover{background:var(--dsw-alias-interactive-bg-hover)}
.kq-header-row{display:flex;align-items:center;gap:8px;flex:none;min-width:0}
.kq-header-row .kq-header{flex:1 1 auto;width:auto;padding-right:0}
.kq-header-cancel{flex:none;margin-right:8px}
.kq-icon{display:grid;place-items:center;flex:none;color:var(--dsw-alias-label-tertiary,currentColor)}
.kq-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--dsw-alias-label-secondary,currentColor)}
.kq-progress{margin-left:auto;font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--dsw-alias-label-tertiary,currentColor)}
.kq-chevron{display:grid;place-items:center;flex:none;color:var(--dsw-alias-label-tertiary,currentColor);transition:transform .15s}
.kq-chevron[data-open=true]{transform:rotate(180deg)}
.kq-panel{display:flex;flex:1 1 auto;flex-direction:column;min-height:0;border-top:0.5px solid var(--dsw-alias-border-l1)}
/* The body and its cue share one box. The cue occupies no flow height — it is pulled up
   over the body's last 23 pixels — so showing it never reallocates the body or moves the
   footer, and the body stays the only scroller: the cue is never a scroll region. */
.kq-body{display:flex;flex:1 1 auto;flex-direction:column;min-height:0}
.kq-scroll{display:flex;flex:1 1 auto;flex-direction:column;gap:10px;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:10px 12px}
/* A focused scrolling body or strip reads as the active surface: the ring is inset so the
   panel's own edges cannot clip it. */
.kq-scroll:focus-visible,.kq-panel:focus-visible,.kq-strip:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:-3px}
/* The cue is small text on the body's own surface, so it uses the secondary label color:
   the tertiary tone measured 3.5:1 on the real light theme, below the 4.5:1 the small text
   needs, while the approved light reference already paints it at the secondary tone. */
.kq-cue{display:flex;align-items:center;justify-content:center;gap:4px;flex:none;min-height:23px;margin-top:-23px;padding:0 8px;border-top:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-specific-menu,Canvas);color:var(--dsw-alias-label-secondary,currentColor);font-size:11px;line-height:1.2;white-space:nowrap;pointer-events:none}
.kq-cue[hidden]{display:none}
/* The cue never covers the body's focus ring: a keyboard-focused body already announces
   that there is more to read, and native keys scroll it. */
.kq-scroll:focus-visible + .kq-cue{display:none}
.kq-footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:8px 12px;border-top:0.5px solid var(--dsw-alias-border-l1);flex-shrink:0}.kq-footer-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;margin-left:auto}.kq-confirm-text{margin:0;flex:1 1 180px;font-size:12px;line-height:1.4;color:var(--dsw-alias-label-secondary,currentColor)}.kq-dismiss{flex:none}.kq-dismiss-confirm{color:var(--dsw-alias-state-error-primary,crimson);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,crimson) 40%,transparent)}
.kq-collapsed-status{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary,currentColor)}.kq-collapsed-status p{margin:0;flex:1 1 auto}
.kq-status{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary,currentColor)}
.kq-step{margin:0;font-size:11px;color:var(--dsw-alias-label-tertiary,currentColor)}
.kq-context{padding-bottom:6px;border-bottom:0.5px solid var(--dsw-alias-border-l1);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,currentColor)}
.kq-context :where(p,ul,ol),.kq-desc :where(p,ul,ol){margin:0 0 .5em}
.kq-context :where(p,ul,ol):last-child,.kq-desc :where(p,ul,ol):last-child{margin-bottom:0}
.kq-slide{display:flex;flex-direction:column;gap:10px;min-width:0}
.kq-question-head{display:flex;flex-wrap:wrap;align-items:flex-start;gap:6px}
.kq-question{margin:0;font-size:14px;font-weight:500;line-height:1.45;color:var(--dsw-alias-label-primary,currentColor)}
.kq-question :where(p,ul,ol){margin:0}
.kq-weight{flex:none;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap}
.kq-weight-critical{background:var(--dsw-alias-state-warn-tertiary,transparent);color:var(--dsw-alias-state-warn-label,currentColor)}
.kq-weight-medium{background:var(--dsw-alias-state-business-tertiary,transparent);color:var(--dsw-alias-state-business-primary,currentColor)}
.kq-weight-easy{background:var(--dsw-alias-state-success-tertiary,transparent);color:var(--dsw-alias-state-success-primary,currentColor)}
.kq-lean{margin:0;font-size:12px;font-style:italic;line-height:1.45;color:var(--dsw-alias-label-tertiary,currentColor)}
.kq-options{display:flex;flex-direction:column;gap:2px;min-width:0;margin:0;padding:0;border:0}
.kq-options legend{margin-bottom:4px;padding:0;font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary,currentColor)}
.kq-option{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:var(--dsw-radius-sm);font-size:13px;color:var(--dsw-alias-label-secondary,currentColor);cursor:pointer;user-select:none}
.kq-option:hover{background:var(--dsw-alias-interactive-bg-hover)}
.kq-option[data-focused=true]{background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-label-primary,currentColor)}
.kq-option[data-selected=true] .kq-option-title{font-weight:500}
.kq-option input{flex:none;margin:0;accent-color:var(--dsw-alias-state-business-primary)}
.kq-option-title{flex:1;min-width:0;overflow-wrap:anywhere}
.kq-ai{flex:none;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary,currentColor);font-size:10px;font-weight:600}
.kq-desc{box-sizing:border-box;min-height:88px;max-height:200px;overflow-y:auto;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base,Canvas);font-size:13px;line-height:1.55;color:var(--dsw-alias-label-secondary,currentColor)}
.kq-desc[data-other=true]{padding:0;overflow:hidden}
/* An option without a description keeps the pane's space: the docked strip must not change height under the pointer. */
.kq-desc[data-empty=true]{border-color:transparent;background:transparent}
.kq-desc-body{min-width:0;overflow-wrap:anywhere}
.kq-desc-empty{margin:0;font-size:12px;font-style:italic;color:var(--dsw-alias-label-tertiary,currentColor)}
.kq-field{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary,currentColor)}
.kq-input{box-sizing:border-box;width:100%;min-height:60px;padding:7px 9px;border:0.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2,GrayText));border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base,Canvas);color:var(--dsw-alias-label-primary,currentColor);font:inherit;font-size:13px;line-height:1.5;resize:vertical}
.kq-input[data-fill=true]{height:100%;min-height:88px;border:0;border-radius:0;resize:none}
.kq-hint{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary,currentColor)}
/* On the status band's tinted background the tertiary tone measures about 3.15:1 in the
   native light theme. The status copy is 12px text that must clear 4.5:1, so the notice
   uses the secondary label; the approved reference already paints it at that tone. */
.kq-notice .kq-hint{color:var(--dsw-alias-label-secondary,currentColor)}
/* The page-local redo line sits on the panel, where the secondary label keeps small text
   legible in both appearances. */
.kq-page-status{margin:0;font-size:11px;font-weight:500;color:var(--dsw-alias-label-secondary,currentColor)}
.kq-redo-hint,.kq-reason-hint{color:var(--dsw-alias-label-secondary,currentColor)}
.kq-error{margin:0;font-size:12px;color:var(--dsw-alias-state-error-primary,crimson)}
/* When the fixed controls cannot all fit, the panel below the header becomes the one
   scrolling surface: the header stays in place, its actions cannot scroll away, and no
   band ever covers the controls it belongs to. The panel sits after the header in forward
   order, so it is the tab stop the keyboard reaches before the answer controls. */
[data-kb-dock-tight] .kq-strip{overflow:hidden}
[data-kb-dock-tight] .kq-panel{flex:1 1 auto;min-height:0;overflow-y:auto;scroll-padding-top:4px}
[data-kb-dock-tight] .kq-body{flex:none}
[data-kb-dock-tight] .kq-scroll{overflow:visible;max-height:none}
[data-kb-dock-tight] .kq-cue{display:none}
/* When the seat cannot hold the controls beside the composer at all, the strip is
   presented above the conversation instead: it stays answerable, scrolls as a whole,
   and leaves the composer reachable again when it is collapsed. */
/* The cramped panel is portaled to the document body and carries its placement; the strip
   fills it and the panel below its header scrolls as the one surface. */
[data-kb-dock-panel] .kq-strip{width:100%;max-width:100%;margin:0;max-height:var(--kb-dock-panel-height,60vh);overflow:hidden;box-shadow:var(--dsw-elevation-panel,0 8px 24px #0003)}
[data-kb-dock-panel] .kq-panel{flex:1 1 auto;min-height:0;overflow-y:auto;scroll-padding-top:4px}
[data-kb-dock-panel] .kq-body{flex:none}
[data-kb-dock-panel] .kq-scroll{overflow:visible;max-height:none}
/* The overlay panel is a compact presentation too: its body scrolls, but the cue is the
   ordinary dock's alone. */
[data-kb-dock-panel] .kq-cue{display:none}
[data-kb-dock-launcher][data-kb-dock-active=false] .kq-panel,
[data-kb-dock-launcher][data-kb-dock-active=false] .kq-collapsed-status{display:none}
/* A refusal in the footer wraps, so it scrolls inside its own band and never pushes the
   action it explains out of the strip. */
.kq-footer .kq-error{flex:1 1 100%;max-height:3.3em;overflow-y:auto;overscroll-behavior:contain}
.kq-waiting{flex:1 1 100%;margin:0;font-size:12px;line-height:1.4;color:var(--dsw-alias-label-secondary,currentColor)}
.kq-new-page{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0;padding:8px 10px;border-left:2px solid var(--dsw-alias-state-business-primary);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-state-business-tertiary,transparent);font-size:12px;line-height:1.4;color:var(--dsw-alias-label-primary,currentColor)}
/* The round-level revision status belongs to the whole round, so it sits above the body's
   scroll region and stays visible on every page, including Additional Notes. Text, not
   colour alone, states the phase and the outcome. */
.kq-notice-band{flex:none;min-width:0;padding:8px 12px 0;overflow-wrap:anywhere}
.kq-notice{display:flex;flex-direction:column;gap:6px;min-width:0;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l1);border-left:2px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base,Canvas);font-size:12px;line-height:1.4;color:var(--dsw-alias-label-primary,currentColor)}
.kq-notice[data-tone=pending],.kq-notice[data-tone=updated]{border-left-color:var(--dsw-alias-state-business-primary,currentColor);background:var(--dsw-alias-state-business-tertiary,transparent)}
.kq-notice[data-tone=failed]{border-left-color:var(--dsw-alias-state-warn-primary,currentColor);background:var(--dsw-alias-interactive-bg-hover,transparent)}
.kq-notice-title{display:block;margin:0;font-size:12px;font-weight:600;line-height:1.4;color:var(--dsw-alias-label-primary,currentColor)}
.kq-notice-row{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:8px;min-width:0}
.kq-notice-copy{display:flex;flex-direction:column;gap:2px;min-width:0}
.kq-notice-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.kq-notice-link{flex:none;min-height:32px}
.kq-question-row{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:6px;min-width:0}
.kq-revise{flex:none;min-height:30px}
.kq-select{box-sizing:border-box;width:100%;min-height:36px;padding:6px 8px;border:1px solid var(--dsw-alias-label-secondary,currentColor);border-color:color-mix(in srgb,var(--dsw-alias-label-secondary,currentColor) 75%,var(--dsw-alias-bg-base,Canvas));border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base,Canvas);color:var(--dsw-alias-label-primary,currentColor);font:inherit;font-size:13px}
/* The reason step's fields need a visible boundary without focus: a non-text control
   boundary must clear 3:1 against the surface it sits on. The native global theme is not
   changed; this scoped stroke is derived from its own label and surface tokens. */
.kq-revision-input{border:1px solid var(--dsw-alias-label-secondary,currentColor);border-color:color-mix(in srgb,var(--dsw-alias-label-secondary,currentColor) 75%,var(--dsw-alias-bg-base,Canvas))}
.kq-select:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:2px}
.kq-primary{flex:none;padding:6px 14px;border:0;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font:inherit;font-size:13px;font-weight:500;cursor:pointer}
.kq-primary:disabled{opacity:.4;cursor:not-allowed}
.kq-secondary{flex:none;padding:6px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary,currentColor);font:inherit;font-size:13px;cursor:pointer}
.kq-secondary:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.kq-secondary:disabled{opacity:.4;cursor:not-allowed}
.kq-header:focus-visible,.kq-primary:focus-visible,.kq-secondary:focus-visible,.kq-question:focus-visible,.kq-input:focus-visible,.kq-dismiss-confirm:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText));outline-offset:2px}
.kq-option:focus-within{box-shadow:inset 0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,CanvasText))}
/* The revision controls keep a usable target on a narrow screen without enlarging the
   compact dock at desktop widths. */
@media(max-width:760px){.kq-scroll{padding:8px}.kq-footer{padding:6px 8px}.kq-confirm-text{font-size:11px}.kq-notice-band{padding:6px 8px 0}.kq-revise,.kq-notice-link,.kq-select{min-height:44px}.kq-notice-actions .kq-secondary,.kq-revision-actions .kq-primary,.kq-revision-actions .kq-secondary{min-height:44px}}
` + attachmentCss;
