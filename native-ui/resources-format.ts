/** @file Resolve multiple clipboard flavors without displaying, fetching or executing the source. */
import { text } from "./labels";

/** A resource has a logical type and an independent physical encoding. */
export const kinds = {
  bookmark: "resBookmark",
  snippet: "resSnippet",
  table: "resTable",
  code: "resCode",
  image: "resImage",
  file: "resFile",
} as const;
/** UTF-8 bytes or a file read in full. No external path is accepted. */
export interface ResourceInput {
  kind: keyof typeof kinds;
  title: string;
  mime: string;
  filename?: string;
  payload: string;
}
/** Original clipboard representations for a single text item. */
export interface Flavors {
  plain?: string;
  html?: string;
  uri?: string;
  tsv?: string;
}
/** Consistent upper bound before local allocation or host invocation. */
export const maxBytes = 8 * 1024 * 1024;
/**
 * Encode binary content without string conversions or variadic argument overflow.
 * @param bytes - Original payload.
 * @returns Standard base64.
 */
export function encodeBytes(bytes: Uint8Array): string {
  let raw = "";
  for (let n = 0; n < bytes.length; n += 8192)
    raw += String.fromCharCode(...bytes.subarray(n, n + 8192));
  return btoa(raw);
}
/**
 * Decode an opaque host response without interpreting filename or contents.
 * @param payload - Verified standard base64.
 * @returns Independent original bytes.
 */
export function decodeBytes(payload: string): Uint8Array<ArrayBuffer> {
  const raw = atob(payload);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
/**
 * Decode a text payload without stripping byte order marks or normalizing newlines.
 * @param payload - Exact bytes as base64.
 * @returns Original text.
 */
export function literal(payload: string): string {
  return new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(decodeBytes(payload));
}
/**
 * Suggest an editable first line while leaving the body untouched.
 * @param value - Copied label or plain text.
 * @param fallback - Short label for whitespace-only data.
 * @returns Safe single-line display title.
 */
export function shortTitle(value: string, fallback: string): string {
  const head = value
    .trim()
    .split(/[\r\n]/, 1)[0]
    .replace(/\s+/gu, " ");
  return Array.from(head).slice(0, 100).join("") || fallback;
}
/**
 * Convert a single textual representation to its portable bytes.
 * @param kind - Closed library kind.
 * @param value - Original string, including leading and trailing spaces.
 * @param title - Existing bookmark label when provided.
 * @returns One item to persist atomically.
 */
function stringItem(
  kind: Exclude<ResourceInput["kind"], "file" | "image">,
  value: string,
  title?: string,
): ResourceInput {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length > maxBytes / 8) throw Error("resTooLarge");
  if (!bytes.length || value.includes("\0")) throw Error("resUnsupported");
  const mime = {
    bookmark: "text/uri-list",
    table: "text/tab-separated-values",
    snippet: "text/plain",
    code: "text/plain",
  }[kind];
  return {
    kind,
    title: shortTitle(title ?? value, text(kinds[kind])),
    mime,
    payload: encodeBytes(bytes),
  };
}
/**
 * Check likely public links early. The native service independently requires a safe DNS name.
 * @param value - Literal URL as copied.
 * @param caption - Optional label from an inert anchor.
 * @returns Bookmark with the unmodified destination string.
 */
function bookmark(value: string, caption?: string): ResourceInput {
  if (!/^https?:\/\/[\w.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(value) || /[\s@\\]/.test(value))
    throw Error("resUnsupported");
  return stringItem("bookmark", value, caption?.trim() || value.split("/")[2].split(/[?#]/)[0]);
}
/**
 * Convert table cells using spreadsheet quoting, independently of any plain text.
 * @param table - Inert clipboard table.
 * @returns TSV preserving empty cells, quotes, tabs and embedded newlines.
 */
function spreadsheet(table: HTMLTableElement): string {
  return Array.from(table.rows, (row) =>
    Array.from(row.cells, (cell) => {
      const value = cell.textContent;
      return /[\t\r\n"]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
    }).join("\t"),
  ).join("\n");
}
/**
 * Keep an equivalent plain export byte-for-byte, including BOM and platform line endings.
 * A single HTML wrapper cell adds no structure to an already tab-separated export.
 * @param table - Inert HTML representation.
 * @param alternative - Plain clipboard representation, which may have lost separators.
 * @returns TSV with the original cell boundaries.
 */
function tableText(table: HTMLTableElement, alternative?: string): string {
  const cells = spreadsheet(table);
  if (!alternative) return cells;
  if (!/[\t\n]/.test(cells) && alternative.includes("\t")) return alternative;
  const normalized = alternative.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  return normalized === cells || normalized === cells + "\n" ? alternative : cells;
}
/**
 * Parse a disconnected template. Never insert its nodes into the document, even for previews.
 * @param html - Bounded clipboard markup.
 * @returns Inert text, table or link candidates.
 */
function inspect(html: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = template.content;
  fragment.querySelectorAll("script,style,noscript,svg,iframe,object").forEach((tag) => tag.remove());
  fragment.querySelectorAll("br").forEach((tag) => tag.replaceWith("\n"));
  return fragment;
}
/**
 * Resolve duplicates in a stable order. Explicit TSV or spreadsheet markup takes precedence
 * over a hyperlink within a cell, and a copied HTML anchor wins over its plain label.
 * @param data - Synchronous clipboard snapshot.
 * @returns One item or a descriptive, localized rejection.
 */
export function fromText(data: Flavors): ResourceInput {
  if (Object.values(data).some((item) => item && item.length > maxBytes / 8)) throw Error("resTooLarge");
  if (data.tsv) return stringItem("table", data.tsv);
  const fragment = inspect(data.html ?? "");
  const table = fragment.querySelector("table");
  if (table) return stringItem("table", tableText(table, data.plain));
  const anchors = fragment.querySelectorAll("a[href]");
  if (anchors.length === 1) return bookmark(anchors[0].getAttribute("href")!, anchors[0].textContent);
  const uri = data.uri?.split(/\r?\n/).filter((v) => v && !v.startsWith("#"));
  if (uri?.length) return bookmark(uri.join("\n"));
  return plain(data.plain || fragment.textContent, !!fragment.querySelector("code,pre"));
}
/**
 * Preserve literal text and prevent accidental saving of local file references.
 * @param value - Plain clipboard representation.
 * @param code - Code markup hints.
 * @returns Exact text bytes with a best-effort classification.
 */
function plain(value: string, code: boolean): ResourceInput {
  const line = value.trim();
  if (/^https?:\/\//i.test(line) && !/[\r\n]/.test(line)) return bookmark(line);
  if (/^(?:[a-z]:[\\/]|file:|\\\\|\/(?:home|Users|mnt|Volumes)\/|javascript:|data:)/i.test(line))
    throw Error("resUnsupported");
  if (code || /^(?:```|(?:const|let|def|fn|class|function|import)\s)/.test(line))
    return stringItem("code", value);
  return stringItem(value.includes("\t") ? "table" : "snippet", value);
}
