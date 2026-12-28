/** @file Bounded session-only clocks. No text, events, queries or record identities are retained. */
/** Supported interactive clocks. */
type Metric = "typing" | "save" | "search";
const samples: Record<Metric, number[]> = { typing: [], save: [], search: [] };
let enabled = false;
let startup: number | null = null;

/** Record renderer readiness once, including a cold page load. */
export function pickerReady() {
  startup ??= Math.round(performance.now());
}

/** Measure a completed operation only during an explicitly enabled session.
 * @param metric - Named clock.
 * @param start - Monotonic beginning of the operation.
 */
export function elapsed(metric: Metric, start: number) {
  if (!enabled) return;
  const buffer = samples[metric];
  buffer.push(Math.max(0, Math.round(performance.now() - start)));
  if (buffer.length > 256) buffer.shift();
}

/** Listen only after developer mode has been revealed. The callback never reads the event. */
export function measure() {
  if (enabled) return;
  enabled = true;
  document.addEventListener(
    "input",
    () => {
      const start = performance.now();
      requestAnimationFrame(() => elapsed("typing", start));
    },
    true,
  );
}

/** Return a nearest-rank p95 or explicit absence for an unobserved operation.
 * @param metric - Local measurement type.
 * @returns Whole milliseconds.
 */
function percentile(metric: Metric) {
  const sorted = [...samples[metric]].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null;
}

/** Unsupported engines must never look like a zero-byte sample.
 * @returns Fixed numeric fields for native validation.
 */
export function metrics() {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return {
    startupMs: startup,
    typingP95Ms: percentile("typing"),
    searchP95Ms: percentile("search"),
    saveP95Ms: percentile("save"),
    heapBytes: memory?.usedJSHeapSize ?? null,
  };
}
