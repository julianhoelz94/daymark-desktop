/** @file Shared generated values used by the typed backup workflow. */

/**
 * Generate fictional records and an independently checksummed image.
 * @param seed - Positive integer in the unsigned 32-bit range.
 * @returns Synthetic input for the native smoke and portable recovery checks.
 */
export function fixture(seed: number): {
  image: string;
  hash: string;
  bytes: number;
  topic: string;
  meeting: string;
  renamed: string;
  point: string;
  task: string;
  reply: string;
  plan: string;
  moved: string;
  deadline: string;
};
