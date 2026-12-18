/** @file Check the rendered picker inside a test-only native web view or an isolated browser. */
(async () => {
  try {
    while (document.querySelector("#picker")?.inert) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const faces = await document.fonts.load('400 16px "DM Sans"');
    const actions = document.querySelectorAll("#picker button:enabled");
    const long = document.documentElement.lang === "en-XA";
    if (long) document.documentElement.style.fontSize = "200%";
    const first = actions[0].getBoundingClientRect();
    const status = document.querySelector("#status").getBoundingClientRect();
    const ready =
      faces.length > 0 &&
      actions.length === 3 &&
      actions[0] === document.activeElement &&
      document.querySelector("#mode").textContent === (long ? "Local files only" : "Local only") &&
      document.querySelector("#create-label").textContent ===
        (long ? "Create a new repository on this computer" : "Create repository") &&
      document.querySelector("#restore-label").textContent === "Restore backup" &&
      [first, status].every((r) => r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight);
    document.title = ready ? "DAYMARK_READY" : "DAYMARK_FAILED";
  } catch {
    document.title = "DAYMARK_FAILED";
  }
})();
