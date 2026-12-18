/** @file Stage one PNG on an exact reply without rendering clipboard content or persisting a draft. */
import type { Drafts } from "./drafts";
import { element, run, status } from "./elements";
import { text } from "./labels";

/**
 * Verify the clipboard's MIME type, length and PNG signature before encoding the action argument.
 * @param file - The only file in the clipboard event.
 * @returns Standard base64 without a data URL prefix.
 * @throws When the selected clipboard item fails the size or PNG checks.
 */
export async function encode(file: File): Promise<string> {
  if (file.type !== "image/png" || file.size < 57 || file.size > 1024 * 1024) throw Error("invalidPng");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (signature.some((byte, i) => bytes[i] !== byte)) throw Error("invalidPng");
  let raw = "";
  for (let start = 0; start < bytes.length; start += 8192) {
    raw += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(raw);
}

/**
 * Leave ordinary text paste to the input. File pastes never replace an existing attachment silently.
 * @param drafts - Window-local store that owns the pending action.
 * @param reply - Stable identifier for the exact saved reply.
 */
export function bindAttachment(drafts: Drafts, reply: string): void {
  const title = element("task");
  title.setAttribute("aria-describedby", "image-hint");
  element("image-hint").hidden = false;
  element("image-pending").hidden = !drafts.image(reply);
  title.addEventListener("paste", (event) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (!files.length) return;
    event.preventDefault();
    void run(async () => {
      if (drafts.image(reply)) throw Error("replacePng");
      if (files.length !== 1) throw Error("invalidPng");
      drafts.stage(reply, await encode(files[0]));
      element("image-pending").hidden = false;
      status(text("pendingPng"));
    });
  });
  element("remove-image").onclick = () => {
    drafts.stage(reply);
    element("image-pending").hidden = true;
    status(text("removedPng"));
    title.focus();
  };
}
