/** @file Shared topic settings and quick color choices. Only explicit activation saves. */
import { run } from "./elements";
import { text } from "./labels";
import { glyph } from "./symbol";

const swatches = [
  ["#007AFF", "topicBlue"],
  ["#FF3B30", "topicRed"],
  ["#34C759", "topicGreen"],
  ["#FFCC00", "topicYellow"],
  ["#32ADE6", "topicSky"],
  ["#FF2D55", "topicPink"],
  ["#00A99D", "topicTeal"],
] as const;

/**
 * Leave Tab, Enter and Space to native buttons. Arrow navigation previews without saving.
 * @param event - Key inside one palette.
 * @param target - Group containing only the seven swatch buttons.
 */
function navigate(event: KeyboardEvent, target: HTMLElement): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
  const buttons = Array.from(target.querySelectorAll("button"));
  const at = buttons.indexOf(event.target as HTMLButtonElement);
  const next = new Map([
    ["ArrowLeft", at - 1],
    ["ArrowUp", at - 1],
    ["ArrowRight", at + 1],
    ["ArrowDown", at + 1],
    ["Home", 0],
    ["End", buttons.length - 1],
  ]).get(event.key);
  if (next === undefined) return;
  event.preventDefault();
  buttons[(next + buttons.length) % buttons.length].focus();
}

/**
 * Mark the exact committed shade. A custom color can leave every preset unselected.
 * @param target - Local swatch container in settings or the topic menu.
 * @param current - Saved six-digit color, in either case.
 * @param change - Persist one color for the bound topic and repaint on success.
 */
export function topicColors(
  target: HTMLElement,
  current: string,
  change: (color: string) => Promise<void>,
): void {
  target.classList.add("topic-colors");
  target.setAttribute("role", "group");
  target.setAttribute("aria-label", text("topicColor"));
  target.replaceChildren();
  target.onkeydown = (event) => navigate(event, target);
  for (const [color, key] of swatches) {
    const button = document.createElement("button");
    const selected = current.toUpperCase() === color;
    button.type = "button";
    button.dataset.color = color;
    button.title = text(key) + " · " + color;
    button.setAttribute("aria-label", text(key));
    button.setAttribute("aria-pressed", String(selected));
    const dot = document.createElement("span");
    dot.style.backgroundColor = color;
    if (selected) dot.append(glyph("M5 12l4.5 4.5L19 7"));
    button.append(dot);
    if (!selected) button.onclick = () => run(() => change(color));
    target.append(button);
  }
}
