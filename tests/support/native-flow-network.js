/** @file Record external requests visible to the smoke web view before page scripts run. */
(() => {
  const local =
    location.protocol === "http:"
      ? /^http:\/\/(?:tauri|ipc)\.localhost(?:\/|$)/
      : /^(?:tauri|ipc):\/\/localhost(?:\/|$)/;
  let blocked = 0;
  addEventListener("securitypolicyviolation", (event) => {
    if (/^(?:https?|wss?):/i.test(event.blockedURI) && !local.test(event.blockedURI)) blocked++;
  });
  window.daymarkRequests = () =>
    blocked +
    performance
      .getEntriesByType("resource")
      .filter((entry) => /^(?:https?|wss?):/i.test(entry.name) && !local.test(entry.name)).length;
})();
