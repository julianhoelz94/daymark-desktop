/** @file Drive the installed web view's controls. The app supplies all persistence and file operations. */
(async () => {
  const { run, data } = window.daymarkCase;
  let operation = "picker";
  let meetingMs = 0,
    actionMs = 0,
    moveMs = 0;

  /**
   * Resolve a visible, enabled control on the current screen.
   * @param {string} selector - DOM selector.
   * @returns {HTMLElement} Mounted control.
   */
  function get(selector) {
    const node = document.querySelector(selector);
    if (!node || node.closest("[hidden],[inert]") || node.disabled) throw Error();
    return node;
  }

  /**
   * Await asynchronous file reads and host calls without assuming an exact frame rate.
   * @param {Function} ready - Postcondition for the current operation.
   */
  async function settled(ready = () => true) {
    const until = performance.now() + 8000;
    while (document.querySelector("main").inert || !ready()) {
      if (performance.now() > until) throw Error();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /**
   * Activate one control and wait for its host call and screen refresh.
   * @param {string} selector - DOM selector for the activated control.
   */
  async function press(selector) {
    get(selector).click();
    await settled();
  }

  /**
   * Exercise form listeners and composition handling. OS-generated key events remain a separate check.
   * @param {string} id - Input identifier, or reply for the current point.
   * @param {string} value - Generated text or calendar day.
   */
  function fill(id, value) {
    const field = get(id === "reply" ? ".agenda-response" : "#" + id);
    field.focus();
    if (document.activeElement !== field) throw Error();
    if (id === "reply") field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    field.value = value;
    field.dispatchEvent(
      new InputEvent("input", { data: value, inputType: "insertText", bubbles: true }),
    );
    if (id === "reply")
      field.dispatchEvent(new CompositionEvent("compositionend", { data: value, bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /** Commit the active editor using its real Enter handler, then wait for the refreshed view. */
  async function enter() {
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }),
    );
    await settled();
  }

  /** Feed the actual paste listener the generated file without accessing the system clipboard. */
  async function paste() {
    operation = "paste";
    const bytes = Uint8Array.from(atob(data.image), (c) => c.charCodeAt(0));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([bytes], "sample.png", { type: "image/png" }));
    get("#task").dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
    await settled(() => document.querySelector("#image-pending:not([hidden])"));
    get("#remove-image");
  }

  /** Check the host-reported digest independently of the generated SQLite file. */
  function verifyImage() {
    if (
      get("#image-hash").textContent !== data.hash ||
      Number(get("#image-size").textContent.match(/\d+/)?.[0]) !== data.bytes
    )
      throw Error();
  }

  /** Drag Friday to Monday, then request undo by the platform's keyboard shortcut. */
  async function dragAndUndo() {
    operation = "drag";
    const initial = get("#revision").textContent;
    const options = { dataTransfer: new DataTransfer(), bubbles: true, cancelable: true };
    get("#plan-chip").dispatchEvent(new DragEvent("dragstart", options));
    const target = get("#next-monday");
    target.dispatchEvent(new DragEvent("dragover", options));
    target.dispatchEvent(new DragEvent("drop", options));
    await settled(() => get("#planned-days").textContent === "05.01.2032");
    get("#undo-move");
    if (get("#due-date").textContent !== "07.01.2032") throw Error();
    operation = "undo";
    const mac = navigator.platform.includes("Mac");
    const focus = get("#action-name");
    focus.focus();
    focus.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        code: "KeyZ",
        ctrlKey: !mac,
        metaKey: mac,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settled(() => get("#planned-days").textContent === "02.01.2032");
    const revision = Number(initial.match(/\d+/)?.[0]) + 2;
    if (
      get("#revision").textContent !== "Revision " + revision ||
      get("#due-date").textContent !== "07.01.2032"
    )
      throw Error();
  }

  /** Confirm the changed plan, untouched deadline and both directions of the exact source link. */
  async function links() {
    operation = "links";
    if (!get("#task-drawer").hasAttribute("open")) await press("#tasks-open");
    await press("#actions button");
    verifyImage();
    const id = get("#action-name").dataset.id;
    if (
      !id ||
      get("#action-name").textContent !== data.task ||
      get("#planned-days").textContent !== "05.01.2032" ||
      get("#due-date").textContent !== "07.01.2032"
    )
      throw Error();
    await press("#source-reply");
    const reply = get("#saved-reply");
    if (
      document.activeElement !== reply ||
      reply.textContent !== data.reply ||
      reply.scrollWidth > reply.clientWidth + 1 ||
      get("#meeting-name").textContent !== data.renamed
    )
      throw Error();
    await press("#linked-actions button");
    if (get("#action-name").dataset.id !== id) throw Error();
  }

  /** Create two meetings with matching names. Only the second gets a point and wrapped reply. */
  async function capture() {
    operation = "missing";
    await press("#open");
    if (!get("#status.error").textContent.startsWith("File missing")) throw Error();
    operation = "create";
    await press("#create");
    fill("topic", data.topic);
    await press("#add-topic");
    operation = "meeting";
    fill("meeting", data.meeting);
    await enter();
    const first = get("#meeting-name").dataset.id;
    await press("#new-meeting");
    if (document.activeElement !== get("#meeting")) throw Error();
    fill("meeting", data.meeting);
    const started = performance.now();
    await enter();
    fill("add-point", data.point);
    await enter();
    fill("reply", data.reply);
    await enter();
    meetingMs = Math.round(performance.now() - started);
    if (get("#meeting-name").dataset.id === first || get("#saved-reply").textContent !== data.reply)
      throw Error();
  }

  /** Create, move and follow the action. Rename through the UI and back up the committed work. */
  async function plan() {
    operation = "action";
    await press('[id^="link-reply-"]');
    fill("task", data.task);
    await paste();
    operation = "action";
    fill("plan", data.plan);
    fill("deadline", data.deadline);
    const started = performance.now();
    await press("#save-action");
    actionMs = Math.round(performance.now() - started);
    if (get("#planned-days").textContent !== "02.01.2032") throw Error();
    verifyImage();
    await dragAndUndo();
    operation = "move";
    fill("move-to", data.moved);
    const beforeMove = performance.now();
    await press("#move");
    moveMs = Math.round(performance.now() - beforeMove);
    await press("#source-reply");
    operation = "rename";
    await press("#meeting-name");
    fill("rename", data.renamed);
    await enter();
    await links();
    operation = "backup";
    await press("#file-options");
    await press("#backup");
    if (!/^Verified revision 10\b/.test(get("#status").textContent)) throw Error();
  }

  /** Cancel a preview once before deliberately saving and opening an independent copy. */
  async function restore() {
    operation = "preview";
    await press("#restore");
    get("#review");
    if (!get("#mode").textContent.includes("Read only")) throw Error();
    await press("#cancel-preview");
    await press("#restore");
    operation = "copy";
    const source = get("#repository").textContent;
    await press("#save-copy");
    if (!source || source === get("#file-name").dataset.id) throw Error();
    await links();
  }

  /** Only report success after every assertion for the requested run has completed. */
  async function scenario() {
    if (run === "zoom") {
      if (document.documentElement.lang !== "en-XA") throw Error();
      return;
    }
    if (run === "fresh") {
      await capture();
      await plan();
    } else if (run === "reopen") {
      operation = "reopen";
      await press("#open");
      await links();
    } else if (run === "restore") await restore();
    else throw Error();
    operation = "close";
    await press("#close");
    get("#picker");
  }

  try {
    await scenario();
    document.title = ["DAYMARK_DONE", meetingMs, actionMs, moveMs, window.daymarkRequests()].join(" ");
  } catch {
    document.title = "DAYMARK_FAILED " + operation;
  }
})();
