/** @file Keep form values and retry identities inside one repository window. */
import { send, type Workspace } from "./bridge";
import { element, run, status } from "./elements";
import { text } from "./labels";

/** A single form's current input, separate from the last successful commit. */
type Fields = Record<string, string>;
/** A write intent before adding its repository revision and retry identity. */
type Change = { kind: string } & Record<string, unknown>;
/** A retry must reuse the original revision, even if a different form has committed since. */
type Receipt = { expectedRevision: number; mutationId: string };

/**
 * Snapshot only editable fields from a known form.
 * @param form - Active meeting, topic, action or movement editor.
 * @returns Field values keyed by stable IDs.
 */
function values(form: HTMLFormElement): Fields {
  const inputs = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "input[id],textarea,select",
  );
  return Object.fromEntries(Array.from(inputs, (input) => [input.id, input.value]));
}

/**
 * Generate a UUIDv4 using the random API available even in custom-scheme web views.
 * @returns Lowercase identifier for one intended write.
 */
function mutationId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join(
    "-",
  );
}

/** Retain edits across view switches, host failures and preview cancellation. */
export class Drafts {
  private images = new Map<string, string>();
  private fields = new Map<string, Fields>();
  private retries = new Map<string, Receipt>();

  /** Current host snapshot. @param data - Validated workspace bound by the host. */
  constructor(public data: Workspace) {}

  /** Identify unsent drafts before closing or switching files. @returns Whether to ask before discard. */
  get dirty(): boolean {
    return this.fields.size > 0 || this.images.size > 0;
  }

  /**
   * Retrieve the attachment for one unsent action.
   * @param reply - Exact reply owning the draft.
   * @returns PNG content only when the user explicitly pasted an image.
   */
  image(reply: string): string | undefined {
    return this.images.get(reply);
  }

  /**
   * Change the draft image and invalidate any retry that no longer describes this action.
   * @param reply - Exact reply owning the draft.
   * @param png - Validated base64 or undefined to discard the staged attachment.
   */
  stage(reply: string, png?: string): void {
    if (png) this.images.set(reply, png);
    else this.images.delete(reply);
    this.retries.delete("action-form:" + reply);
  }

  /** Refresh saved records while retaining uncommitted fields. */
  async refresh(): Promise<void> {
    this.data = await send({ kind: "execute", command: { version: 1, kind: "read" } });
  }

  /**
   * Bind one form to its owning record. Never clear a draft before commit.
   * @param id - Form identifier.
   * @param owner - Record ID for this edit.
   * @param change - Convert the form to a typed host operation.
   * @param saved - Select the committed record from its original receipt.
   * @param repaint - Rebind every control after a successful save or competing write.
   */
  bind(
    id: string,
    owner: string,
    change: (fields: Fields) => Change,
    saved: (snapshot: Workspace) => void,
    repaint: () => void,
  ): void {
    const form = element<HTMLFormElement>(id);
    if (!this.data.writable) return;
    form.noValidate = true;
    const key = id + ":" + owner;
    const initial = values(form);
    const draft = this.fields.get(key);
    if (draft)
      for (const [field, value] of Object.entries(draft)) element<HTMLInputElement>(field).value = value;
    form.oninput = () => {
      const next = values(form);
      if (JSON.stringify(next) === JSON.stringify(initial)) this.fields.delete(key);
      else this.fields.set(key, next);
      this.retries.delete(key);
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      if (!form.checkValidity()) {
        status(text("invalid_request"), true);
        form.querySelector<HTMLElement>(":invalid")!.focus();
        return;
      }
      return run(async () => {
        const fields = values(form);
        this.fields.set(key, fields);
        const request = change(fields);
        const retry = this.retries.get(key);
        const receipt = retry ?? {
          mutationId: mutationId(),
          expectedRevision: this.data.revision,
        };
        this.retries.set(key, receipt);
        try {
          const result = await send({
            kind: "execute",
            command: { version: 1, ...request, ...receipt },
          });
          if (retry) await this.refresh();
          else this.data = result;
          this.fields.delete(key);
          this.retries.delete(key);
          saved(result);
        } catch (error) {
          if (error instanceof Error && error.message === "stale_revision") {
            this.retries.delete(key);
            await this.refresh();
            repaint();
          }
          throw error;
        }
        repaint();
        status(text("saved"));
      });
    };
  }
}
