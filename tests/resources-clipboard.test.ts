/** @file Offline representation precedence, clipboard failures and exact byte round trips. */
// @vitest-environment jsdom
import { Blob as NativeBlob, File as NativeFile } from "node:buffer";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { decodeBytes, encodeBytes, fromText, literal, maxBytes } from "../native-ui/resources-format";
import {
  pasteEvent,
  selectedFiles,
  copyClipboard,
  readClipboard,
} from "../native-ui/resources-clipboard";

/** A synthetic clipboard item preserving all supplied representations. */
class Item {
  static supports = vi.fn(() => true);
  types: string[];
  /** Build in-memory flavors. @param data - Representations keyed by media type. */
  constructor(readonly data: Record<string, Blob>) {
    this.types = Object.keys(data);
  }
  /** Resolve the requested flavor. @param type - Clipboard MIME key. @returns Selected blob. */
  async getType(type: string): Promise<Blob> {
    return this.data[type];
  }
}
const read = vi.fn();
const readText = vi.fn();
const write = vi.fn();
const writeText = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("ClipboardItem", Item);
  vi.stubGlobal("navigator", { clipboard: { read, write, readText, writeText } });
  vi.stubGlobal("File", NativeFile);
  vi.stubGlobal("Blob", NativeBlob);
});
afterEach(() => vi.unstubAllGlobals());

it("resolves one anchor over plain text and leaves nested markup entirely inert", () => {
  const address = "HTTPS://docs.example/資料?v=%2B&view=1#s";
  const input = fromText({
    plain: "label",
    html: '<a href="HTTPS://docs.example/資料?v=%2B&amp;view=1#s"><b>Two</b> words<script>alert(1)</script></a>',
  });
  expect(input).toMatchObject({ title: "Two words", kind: "bookmark", mime: "text/uri-list" });
  expect(literal(input.payload)).toBe(address);
  expect(fromText({ uri: "# comment\r\n" + address + "\r\n" }).title).toBe("docs.example");
  expect(fromText({ plain: address }).payload).toBe(input.payload);
  expect(
    literal(fromText({ html: '<i>Actual</i><br>line<img src="invalid"><style>bad</style>' }).payload),
  ).toBe("Actual\nline");
  expect(document.querySelector("script,img,style")).toBeNull();
  for (const plain of [
    "javascript:alert(0)",
    "file:///tmp/item",
    "https://u:p@docs.example",
    "C:\\item",
    "a\0b",
    "",
  ]) {
    expect(() => fromText({ plain })).toThrow("resUnsupported");
  }
});

it("keeps HTML cell boundaries when the alternate text collapses empty cells", async () => {
  const html = "<table><tr><td>A</td><td></td><td>B</td></tr></table>";
  for (const plain of ["A B", "A\tB", "A\t\tB\nextra"]) {
    const item = fromText({ plain, html });
    expect(item.kind).toBe("table");
    await copyClipboard({ ...item, filename: null }, Promise.resolve(item.payload));
    expect(writeText).toHaveBeenLastCalledWith("A\t\tB");
  }
  const tsv = "other\t\tcolumns\r\n";
  expect(literal(fromText({ plain: "A B", html, tsv }).payload)).toBe(tsv);
  expect(literal(fromText({ plain: "A\t\tB", html }).payload)).toBe("A\t\tB");
  expect(literal(fromText({ plain: tsv, html: "<table><tr><td>label</td></tr></table>" }).payload)).toBe(
    tsv,
  );
  expect(
    literal(fromText({ plain: "A\tB", html: "<table><tr><td>A\tB</td></tr></table>" }).payload),
  ).toBe('"A\tB"');
});

it("keeps quoted cell boundaries and original whitespace through copy", async () => {
  const cells = 'a\t\t"x\ny"\n"b""c"\tz\t';
  const html =
    '<table><tr><td>a</td><td></td><td>x<br>y</td></tr><tr><td>b"c</td><td>z</td><td></td></tr></table>';
  expect(literal(fromText({ html }).payload)).toBe(cells);
  const source = "\ufeff" + cells + "\r\n";
  expect(literal(fromText({ html, plain: source }).payload)).toBe(source);
  const item = fromText({ tsv: source, plain: "alternative" });
  expect(item.kind).toBe("table");
  await copyClipboard({ ...item, filename: null }, Promise.resolve(item.payload));
  expect(writeText).toHaveBeenCalledWith(source);
  for (const plain of ["   ", "  \n\t", "let x = 1;\r\n   ", "  long  text\n"]) {
    expect(literal(fromText({ plain }).payload)).toBe(plain);
  }
  expect(fromText({ html: "<pre>    example</pre>" }).kind).toBe("code");
  expect(fromText({ plain: cells }).kind).toBe("table");
  expect(() => fromText({ plain: "x".repeat(maxBytes) })).toThrow("resTooLarge");
  expect(() => fromText({ plain: "π".repeat(maxBytes / 8) })).toThrow("resTooLarge");
});

it("prefers files, retains duplicate filenames and rejects entire oversized or unreadable batches", async () => {
  const bytes = randomBytes(9205);
  const file = new File([new Uint8Array(bytes)], "試作.bin");
  const other = new File([file], "B.jpg", { type: "image/jpeg" });
  const transfer = { files: [file, other], getData: vi.fn() } as unknown as DataTransfer;
  const items = await pasteEvent(transfer);
  expect(items.map((i) => i.filename)).toEqual(["試作.bin", "B.jpg"]);
  expect(items[0].payload).toBe(items[1].payload);
  expect(Buffer.from(decodeBytes(items[0].payload))).toEqual(bytes);
  expect(transfer.getData).not.toHaveBeenCalled();
  await expect(pasteEvent(null)).rejects.toThrow("resReadFailed");
  await expect(selectedFiles([new File([], "empty")])).rejects.toThrow("resUnsupported");
  await expect(selectedFiles([new File(["x"], "C:\\z.txt")])).rejects.toThrow("resUnsupported");
  await expect(selectedFiles([file, { size: maxBytes } as File])).rejects.toThrow("resTooLarge");
  await expect(selectedFiles(Array(17).fill(file))).rejects.toThrow("resTooLarge");
  await expect(
    selectedFiles([
      file,
      { size: 1, name: "B", type: "", arrayBuffer: () => Promise.reject(Error("read")) } as File,
    ]),
  ).rejects.toThrow("read");
});

it("preserves a binary file and original screenshot via the private clipboard flavor", async () => {
  const bytes = new Uint8Array(randomBytes(53));
  const payload = encodeBytes(bytes);
  const source = { filename: "Deck.bin", kind: "file", mime: "application/octet-stream" };
  await copyClipboard(source, Promise.resolve(payload));
  read.mockResolvedValueOnce(write.mock.calls[0][0]);
  expect((await readClipboard())[0]).toMatchObject({ ...source, payload });
  const png = { filename: null, kind: "image", mime: "image/png" };
  await copyClipboard(png, Promise.resolve(payload));
  expect(write.mock.calls[1][0][0].types).toEqual(["image/png", "web application/x-daymark-file"]);
  Item.supports.mockReturnValueOnce(false);
  await copyClipboard(png, Promise.resolve(payload));
  read.mockResolvedValueOnce(write.mock.calls[2][0]);
  expect((await readClipboard())[0]).toMatchObject({ kind: "image", payload });
  write.mockRejectedValueOnce(Error("denied"));
  await expect(copyClipboard(source, Promise.resolve(payload))).rejects.toThrow("resWriteFailed");
});

it("reads only through a requested API and distinguishes rejection, oversized and unsupported representations", async () => {
  read.mockResolvedValueOnce([
    new Item({
      "text/plain": new Blob(["label"]),
      "text/html": new Blob(['<a href="https://docs.example/path">Date</a>']),
    }),
  ]);
  expect((await readClipboard())[0].title).toEqual("Date");
  read.mockRejectedValueOnce(Error("no"));
  await expect(readClipboard()).rejects.toThrow("resReadFailed");
  expect(readText).not.toHaveBeenCalled();
  read.mockResolvedValueOnce([new Item({ "text/plain": { size: maxBytes } as Blob })]);
  await expect(readClipboard()).rejects.toThrow("resTooLarge");
  read.mockResolvedValueOnce([
    new Item({ "web application/x-daymark-file": { size: maxBytes * 3 } as Blob }),
  ]);
  await expect(readClipboard()).rejects.toThrow("resTooLarge");
  read.mockResolvedValueOnce([new Item({ "web application/x-daymark-file": new Blob(["{}"]) })]);
  await expect(readClipboard()).rejects.toThrow("resUnsupported");
  vi.stubGlobal("navigator", { clipboard: { readText } });
  readText.mockResolvedValueOnce("  excerpt\n");
  expect(literal((await readClipboard())[0].payload)).toBe("  excerpt\n");
});
