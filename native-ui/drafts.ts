/** @file Bind form drafts to one tab and protect edits while other windows commit. */
import { send, type Workspace } from "./bridge";
import { element, run, status } from "./elements";
import { label, text } from "./labels";

/** A single form's current input, separate from the last successful commit. */
type Fields = Record<string, string>;
/** A write intent before adding its repository revision and retry identity. */
type Change = { kind: string } & Record<string, unknown>;
/** A retry must reuse the original revision, even if a different form has committed since. */
type Receipt = { expectedRevision: number; mutationId: string };
/** Compare each edit with the committed values seen when typing began. */
interface Pending {
  base: Fields;
  fields: Fields;
  retry?: Receipt;
}
/** Only unsent fields and images are checkpointed. Snapshots stay in the repository. */
export interface DraftState {
  forms: Record<string, Pending>;
  images: Record<string, string>;
}

/**
 * Snapshot only editable fields from a known form.
 * @param form - Active meeting, topic, action or movement editor.
 * @returns Field values keyed by stable IDs.
 */
function values(form: HTMLFormElement): Fields {
  const inputs = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "input[id],textarea[id],select[id]",
  );
  return Object.fromEntries(Array.from(inputs, (input) => [input.id, input.value]));
}

/**
 * Generate a UUIDv4 using the random API available even in custom-scheme web views.
 * @returns Lowercase identifier for one intended write or tab.
 */
export function mutationId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join(
    "-",
  );
}

/**
 * Hold a competing value next to its input until the user chooses the basis for the next save.
 * @param field - Active editor control with the local value.
 * @param current - Value from the latest committed version.
 * @param draft - Original values for this form.
 */
function conflict(field: HTMLInputElement, current: string, draft: Pending): void {
  const area = document.createElement("div");
  area.className = "draft-conflict";
  const detail = document.createElement("p");
  detail.textContent = text("tabCurrent", { value: current });
  area.append(detail);
  for (const key of ["tabUseMine", "tabUseSaved"] as const) {
    const button = document.createElement("button");
    button.type = "button";
    label(button, key);
    button.onclick = () => {
      draft.base[field.id] = current;
      if (key === "tabUseSaved") field.value = current;
      area.remove();
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.focus();
    };
    area.append(button);
  }
  (field.closest("label") ?? field).after(area);
}

/**
 * Rebase untouched fields only. Preserve an unacknowledged request exactly, including defaults
 * such as yesterday's meeting date. The host checks both its identity and its contents on replay.
 * @param form - Fresh form containing the latest saved values.
 * @param draft - Tab-local edits.
 * @param latest - Current values from this binding.
 */
function restore(form: HTMLFormElement, draft: Pending, latest: Fields): void {
  for (const [id, current] of Object.entries(latest)) {
    const input = element<HTMLInputElement>(id);
    const local = draft.fields[id];
    const original = draft.base[id];
    const pinned = !!draft.retry || id === "move-from" || id.endsWith("-destination");
    if (pinned || (local !== original && local !== current)) {
      input.value = local;
      if (!pinned && original !== current) conflict(input, current, draft);
    } else {
      draft.base[id] = current;
      draft.fields[id] = current;
    }
  }
  if (form.querySelector(".draft-conflict")) form.setAttribute("aria-description", text("tabChoose"));
}

/** Retain edits across tab switches, host failures and preview cancellation. */
export class Drafts {
  private images = new Map<string, string>();
  private fields = new Map<string, Pending>();
  changed?: () => void;
  checkpoint?: () => Promise<void>;

  /** Current host snapshot. @param data - Validated workspace bound by the host. */
  constructor(public data: Workspace) {}

  /** Identify unsent drafts before closing or switching files. @returns Whether to ask before discard. */
  get dirty(): boolean {
    return this.fields.size > 0 || this.images.size > 0;
  }

  /**
   * Offer a preview of a suspended block without mounting another editor.
   * @param form - Stable form ID.
   * @param owner - Owning record.
   * @param field - Draft text identifier.
   * @returns Latest uncommitted text, including an intentional empty string.
   */
  pending(form: string, owner: string, field: string): string | undefined {
    return this.fields.get(form + ":" + owner)?.fields[field];
  }

  /** Snapshot editable state before switching or checkpointing. @returns Independent local copy. */
  snapshot(): DraftState {
    return structuredClone({
      forms: Object.fromEntries(this.fields),
      images: Object.fromEntries(this.images),
    });
  }

  /** Select the new tab's editable state. @param state - Retrieved local checkpoint or clean tab. */
  load(state: DraftState): void {
    this.fields = new Map(Object.entries(state.forms));
    this.images = new Map(Object.entries(state.images));
  }

  /**
   * Check for a draft before removing an editable record.
   * @param id - Stable form ID.
   * @param owner - Record being edited.
   * @returns Whether that form holds unsent input.
   */
  hasDraft(id: string, owner: string): boolean {
    return this.fields.has(id + ":" + owner);
  }

  /**
   * Forget an explicitly discarded form.
   * @param id - Stable form ID.
   * @param owner - Record being edited.
   */
  discard(id: string, owner: string): void {
    this.fields.delete(id + ":" + owner);
    this.changed?.();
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
    const form = this.fields.get("action-form:" + reply);
    if (form) delete form.retry;
    this.changed?.();
  }

  /** Refresh saved records while retaining uncommitted fields. */
  async refresh(): Promise<void> {
    this.data = await send({ kind: "execute", command: { version: 1, kind: "read" } });
  }

  /**
   * Save a direct action without changing any unsent form.
   * @param change - Host operation details.
   * @returns Newly acknowledged snapshot.
   */
  async commit(change: Change): Promise<Workspace> {
    this.data = await send({
      kind: "execute",
      command: { ...change, version: 1, mutationId: mutationId(), expectedRevision: this.data.revision },
    });
    return this.data;
  }

  /**
   * Keep the original receipt until acknowledgement and refresh after a replay.
   * @param draft - Form and its previous retry identity.
   * @param request - Validated action derived from this form.
   * @param repaint - Rebind controls after a rejected stale write.
   * @returns The original receipt, including its generated record IDs.
   */
  private async save(draft: Pending, request: Change, repaint: () => void): Promise<Workspace> {
    const retry = draft.retry;
    draft.retry ??= { mutationId: mutationId(), expectedRevision: this.data.revision };
    // Keep this command independent of subsequent typing during a background save.
    const command = { version: 1, ...request, ...draft.retry };
    try {
      await this.checkpoint?.();
      const result = await send({ kind: "execute", command });
      if (retry) await this.refresh();
      else this.data = result;
      return result;
    } catch (error) {
      if (error instanceof Error && error.message === "stale_revision") {
        delete draft.retry;
        await this.refresh();
        repaint();
      }
      this.changed?.();
      throw error;
    }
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
    const draft = this.fields.get(key) ?? { base: { ...initial }, fields: { ...initial } };
    if (this.fields.has(key)) restore(form, draft, initial);
    form.oninput = () => {
      const next = values(form);
      if (draft.retry && Object.keys(next).every((id) => next[id] === draft.fields[id])) return;
      draft.fields = next;
      delete draft.retry;
      if (JSON.stringify(draft.fields) === JSON.stringify(initial)) this.fields.delete(key);
      else this.fields.set(key, draft);
      this.changed?.();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      if (form.querySelector(".draft-conflict")) {
        status(text("tabChoose"), true);
        form.querySelector<HTMLButtonElement>(".draft-conflict button")!.focus();
        return;
      }
      if (!form.checkValidity()) {
        status(text("invalid_request"), true);
        form.querySelector<HTMLElement>(":invalid")!.focus();
        return;
      }
      const live = form.dataset.background ? element(form.dataset.background) : undefined;
      return run(async () => {
        draft.fields = values(form);
        this.fields.set(key, draft);
        const result = await this.save(draft, change(draft.fields), repaint);
        if (live?.dataset.composing)
          await new Promise((resolve) =>
            live.addEventListener("compositionend", resolve, { once: true }),
          );
        this.discard(id, owner);
        saved(result);
        repaint();
        status(text("saved"));
      }, live);
    };
  }
}
