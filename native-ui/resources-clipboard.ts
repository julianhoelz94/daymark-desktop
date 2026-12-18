/** @file User-initiated offline paste and copy, including lossless binary clipboard transfers. */
import {
  decodeBytes,
  encodeBytes,
  fromText,
  literal,
  maxBytes,
  shortTitle,
  type ResourceInput,
} from "./resources-format";
import { text } from "./labels";

/** A custom clipboard type preserves filenames and raw bytes that a WebView may re-encode. */
const envelope = "web application/x-daymark-file";
const images = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const flavors = ["text/plain", "text/html", "text/uri-list", "text/tab-separated-values"];

/**
 * Check aggregate size before consuming files or sending a transaction.
 * @param sizes - One length per selected object.
 */
function check(sizes: number[]): void {
  if (!sizes.length || sizes.includes(0)) throw Error("resUnsupported");
  if (sizes.length > 16 || sizes.reduce((n, size) => n + size, 0) > maxBytes) throw Error("resTooLarge");
}
/**
 * Convert a named file or a clipboard image to one resource.
 * @param blob - Original file bytes.
 * @param name - Portable filename from the picker or generated screenshot name.
 * @param type - Bare media type.
 * @returns Named resource without a filesystem reference.
 */
async function binary(blob: Blob, name: string, type: string): Promise<ResourceInput> {
  check([blob.size]);
  if (!name.trim() || /[:\\/]/.test(name)) throw Error("resUnsupported");
  const mime = /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream";
  const kind = images.includes(mime) ? "image" : "file";
  return {
    kind,
    filename: name,
    title: shortTitle(name, text("resFile")),
    mime,
    payload: encodeBytes(new Uint8Array(await blob.arrayBuffer())),
  };
}
/**
 * Stage every file before writing. A failed or cancelled selection creates nothing.
 * @param files - Snapshot of the native file selection.
 * @returns Independent logical entries, including identical files.
 */
export async function selectedFiles(files: File[]): Promise<ResourceInput[]> {
  check(files.map((file) => file.size));
  return Promise.all(files.map((file) => binary(file, file.name, file.type)));
}
/**
 * Read clipboard event data synchronously during its protected lifetime.
 * @param data - Payload from a paste gesture inside the resources dialog.
 * @returns A complete batch with file representations preferred over alternate text.
 */
export async function pasteEvent(data: DataTransfer | null): Promise<ResourceInput[]> {
  if (!data) throw Error("resReadFailed");
  if (data.files.length) return selectedFiles(Array.from(data.files));
  const [plain, html, uri, tsv] = flavors.map((type) => data.getData(type));
  return [fromText({ plain, html, uri, tsv })];
}
/**
 * Reconstruct a custom file representation without trusting caller metadata.
 * @param blob - Local Daymark clipboard envelope.
 * @returns A checked file with a title derived from its leaf name.
 */
async function unpack(blob: Blob): Promise<ResourceInput> {
  if (blob.size > maxBytes * 2) throw Error("resTooLarge");
  const data = JSON.parse(await blob.text());
  if (
    typeof data?.filename !== "string" ||
    typeof data.mime !== "string" ||
    typeof data.payload !== "string"
  )
    throw Error("resUnsupported");
  return binary(new Blob([decodeBytes(data.payload)]), data.filename, data.mime);
}
/**
 * Prefer exact Daymark bytes, then a native image, then overlapping text formats.
 * @param item - System clipboard object for one logical item.
 * @returns One normalized resource.
 */
async function clipboardItem(item: ClipboardItem): Promise<ResourceInput> {
  if (item.types.includes(envelope)) return unpack(await item.getType(envelope));
  const image = images.find((type) => item.types.includes(type));
  if (image) return binary(await item.getType(image), text("resImage") + "." + image.slice(6), image);
  const [plain, html, uri, tsv] = await Promise.all(
    flavors.map(async (type) => {
      if (!item.types.includes(type)) return "";
      const blob = await item.getType(type);
      if (blob.size > maxBytes / 8) throw Error("resTooLarge");
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await blob.arrayBuffer());
    }),
  );
  return fromText({ plain, html, uri, tsv });
}
/**
 * Explicit Paste only. Permission failure must not trigger a second clipboard read.
 * @returns Synchronized list, with no writes until all representations validate.
 */
export async function readClipboard(): Promise<ResourceInput[]> {
  try {
    const clipboard = navigator.clipboard;
    if (!clipboard.read) return [fromText({ plain: await clipboard.readText() })];
    const batch = await clipboard.read();
    check(batch.map(() => 1));
    const result: ResourceInput[] = [];
    let total = 0;
    for (const item of batch) {
      const input = await clipboardItem(item);
      total += decodeBytes(input.payload).length;
      check([total]);
      result.push(input);
    }
    return result;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("res")) throw error;
    throw Error("resReadFailed");
  }
}
/**
 * Write literal text or an exact binary representation. Only PNG gets a standard WebView
 * image flavor. Other opaque files stay in a custom file envelope and can also be saved.
 * @param item - Stored representation and original filename.
 * @param source - Verified content being fetched in the same gesture.
 */
export async function copyClipboard(
  item: { kind: string; filename: string | null; mime: string },
  source: Promise<string>,
): Promise<void> {
  try {
    const payload = await source;
    if (item.kind !== "file" && item.kind !== "image") {
      await navigator.clipboard.writeText(literal(payload));
      return;
    }
    const data: Record<string, Blob> = {};
    if (item.mime === "image/png" && item.kind === "image")
      data[item.mime] = new Blob([decodeBytes(payload)], { type: item.mime });
    if (!data[item.mime] || ClipboardItem.supports?.(envelope)) {
      const metadata = { filename: item.filename || "image.png", mime: item.mime, payload };
      data[envelope] = new Blob([JSON.stringify(metadata)], { type: envelope.slice(4) });
    }
    await navigator.clipboard.write([new ClipboardItem(data)]);
  } catch {
    throw Error("resWriteFailed");
  }
}
