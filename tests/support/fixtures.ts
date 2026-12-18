/** @file Generate fictional records from a random, replayable seed without filesystem access. */
import type { Capture } from "../../src/entities/action";

/**
 * Produce a new unsigned seed without consulting user or machine data.
 * @returns A number suitable for printing in a failure report.
 */
export function newSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

/**
 * Derive a repeatable series of invented names and dates from one seed.
 * The generator has no file, clipboard, account, time or network inputs.
 * @param seed - Unsigned 32-bit value, randomly chosen unless replaying a failure.
 * @returns A generator for the next synthetic meeting and action.
 */
export function fixtureFactory(seed: number = newSeed()): () => Capture {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new RangeError("Invalid fixture seed.");
  let state = seed;
  /** Advance the integer stream for synthetic names and dates.
   * @returns The next unsigned integer.
   */
  function next(): number {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  }
  /** Assemble a pronounceable fictional name with a short distinguishing suffix.
   * @returns A generated name unrelated to any customer repository.
   */
  function name(): string {
    const syllables = ["ori", "zel", "lu", "mio", "qu", "fen", "vai", "pra", "ibu", "sho", "ka"];
    return (
      Array.from({ length: 3 }, () => syllables[next() % syllables.length]).join("") +
      "-" +
      next().toString(36)
    );
  }
  return () => {
    const day = 1 + (next() % 20);
    const month = String(1 + (next() % 12)).padStart(2, "0");
    const date = "2032-" + month + "-";
    return {
      meeting: "Workshop " + name(),
      task: "Review " + name(),
      reply: "Try " + name() + "\nCompare " + name(),
      planned: date + String(day).padStart(2, "0"),
      due: date + String(day + 7).padStart(2, "0"),
    };
  };
}
