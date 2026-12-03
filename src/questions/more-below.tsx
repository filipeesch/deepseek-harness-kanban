/**
 * The non-interactive **More below** cue of the normal docked body.
 *
 * It is decorative chrome for a sighted reader: it never takes focus, never intercepts a
 * pointer, and never reserves height, so showing or hiding it cannot move the body, the
 * footer, or the answer controls. The body's own accessible name already says the page
 * scrolls, so the cue is hidden from assistive technology.
 */
export function MoreBelow({ visible }: { readonly visible: boolean }) {
  return <div className="kq-cue" hidden={!visible} aria-hidden="true">
    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M4 6l4 4 4-4" /></svg>
    <span>More below</span>
  </div>;
}
