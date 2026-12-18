/** @file Inline icons for compact document and calendar commands. */
/**
 * Use vector artwork for familiar actions without discarding the localized button name.
 * @param button - Labeled command.
 * @param path - Static icon geometry in a 24-unit view box.
 */
export function icon(button: HTMLElement, path: string): void {
  button.title = button.textContent!;
  button.setAttribute("aria-label", button.title);
  button.classList.add("symbol");
  button.replaceChildren(glyph(path));
}

/**
 * Draw a local vector symbol that does not change the command's accessible name.
 * @param path - Static path in the standard view box.
 * @returns Decorative icon.
 */
export function glyph(path: string): SVGSVGElement {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  const stroke = document.createElementNS(namespace, "path");
  stroke.setAttribute("d", path);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.append(stroke);
  return svg;
}
