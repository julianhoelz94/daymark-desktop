/** @file Check multiline CSV, quoted punctuation, formula prefixes and truncation. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rows } from "./verify-export.mjs";
test("read quoted records without interpreting cell data", () => {
  assert.deepEqual(rows('"a, ""b""","冬\nnext"\r\n'), [['a, "b"', "冬\nnext"]]);
  for (const bad of ['"\t=cmd"\r\n', '"@test"\r\n', '"unfinished",', '"missing delimiter"'])
    assert.throws(() => rows(bad));
});
