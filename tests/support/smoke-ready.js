/** @file Check the rendered picker inside a test-only native web view or an isolated browser. */
(async () => {
  const instrumented = typeof window.daymarkRequests === "function";

  /**
   * Confirm the initial host call finished successfully before testing the controls.
   * @param {HTMLElement} picker - Screen disabled while the host resolves the current repository.
   */
  async function checkCurrent(picker) {
    if (instrumented && typeof window.__TAURI_INTERNALS__?.invoke !== "function") throw Error();
    const until = performance.now() + 10000;
    while (picker.inert) {
      if (performance.now() >= until) throw Error();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (document.querySelector("#status.error")) throw Error();
  }

  let stage = "startup";
  let timer;
  try {
    const picker = document.querySelector("#picker");
    if (!picker) throw Error();
    stage = "current";
    await checkCurrent(picker);
    stage = "fonts";
    const faces = await Promise.race([
      document.fonts.load('400 16px "DM Sans"'),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve([]), 10000);
      }),
    ]);
    if (!faces.length) throw Error();
    stage = "controls";
    const actions = document.querySelectorAll("#picker button:enabled");
    if (
      Array.from(actions, (button) => button.id).join(",") !==
      "create,open,restore,protected-create,protected-open,health-inspect"
    )
      throw Error();
    stage = "focus";
    if (actions[0] !== document.activeElement) throw Error();
    stage = "labels";
    const long = document.documentElement.lang === "en-XA";
    if (long) document.documentElement.style.fontSize = "200%";
    if (
      document.querySelector("#mode").textContent !== (long ? "Local files only" : "Local only") ||
      document.querySelector("#create-label").textContent !==
        (long ? "Create a new repository on this computer" : "Create repository") ||
      document.querySelector("#restore-label").textContent !== "Restore backup"
    )
      throw Error();
    stage = "bounds";
    const first = actions[0].getBoundingClientRect();
    const status = document.querySelector("#status").getBoundingClientRect();
    const visible = [first, status].every(
      (r) => r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight,
    );
    if (!visible) throw Error();
    document.title = "DAYMARK_READY";
  } catch {
    document.title = instrumented ? "DAYMARK_FAILED " + stage : "DAYMARK_FAILED";
  } finally {
    clearTimeout(timer);
  }
})();
