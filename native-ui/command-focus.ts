/** @file Return from keyboard commands without moving the caret or scrolling the page. */

/** Capture the initiating field before moving focus into a command or Inbox dialog.
 * @returns Restore focus if still present, or explicitly allow a repaint within the same tab.
 */
export function rememberFocus(): (repainted?: boolean) => void {
  const prior = document.activeElement;
  if (!(prior instanceof HTMLElement)) return () => {};
  const range = selection(prior);
  return (repainted = false) => {
    const target = prior.isConnected ? prior : repainted && document.getElementById(prior.id);
    if (!target) return;
    target.focus({ preventScroll: true });
    if (range && (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) {
      target.setSelectionRange(range.start, range.end, range.direction);
      target.scrollTop = range.top;
      target.scrollLeft = range.left;
    }
  };
}

/** Read the direction as well as both ends so Shift+Arrow continues from the right end.
 * @param node - Focused element before opening a dialog.
 * @returns Selection coordinates for text controls, otherwise undefined.
 */
function selection(node: HTMLElement) {
  if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) return;
  if (node.selectionStart === null || node.selectionEnd === null) return;
  return {
    start: node.selectionStart,
    end: node.selectionEnd,
    direction: node.selectionDirection ?? "none",
    top: node.scrollTop,
    left: node.scrollLeft,
  };
}
