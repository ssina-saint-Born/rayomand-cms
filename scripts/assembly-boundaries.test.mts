import assert from "node:assert/strict";
import test from "node:test";
import {
  ASSEMBLY_ACCESS_LEVELS,
  ACCESS_PRESETS,
  ASSEMBLY_GROUP_CANS,
  ASSEMBLY_FORUM_CANS,
} from "../lib/assembly/types.ts";
import {
  AssemblyPrefixValidationError,
  validateAssemblyPrefixForumId,
  validateAssemblyPrefixId,
} from "../lib/assembly/prefixes.ts";

test("forum access presets cover every declared capability", () => {
  for (const level of ASSEMBLY_ACCESS_LEVELS) {
    const preset = ACCESS_PRESETS[level];
    for (const capability of ASSEMBLY_FORUM_CANS) {
      assert.equal(typeof preset[capability], "boolean", `${level}.${capability}`);
    }
  }
});

test("moderator preset grants private and moderation access without granting full access", () => {
  assert.equal(ACCESS_PRESETS.moderator.view_private, true);
  assert.equal(ACCESS_PRESETS.moderator.moderate, true);
  assert.equal(ACCESS_PRESETS.moderator.view, true);
  assert.equal(ACCESS_PRESETS.full.view_private, true);
  assert.equal(ACCESS_PRESETS.standard.view_private, false);
  assert.equal(ACCESS_PRESETS.standard.moderate, false);
});

test("moderation permissions are distinct from global forum management", () => {
  assert.equal(ASSEMBLY_GROUP_CANS.includes("moderate_content"), true);
  assert.equal(ASSEMBLY_GROUP_CANS.includes("manage_forums"), true);
  assert.equal(ASSEMBLY_FORUM_CANS.includes("moderate"), true);
});

test("prefix identifiers reject unsafe values", () => {
  assert.equal(validateAssemblyPrefixId(12), 12);
  assert.equal(validateAssemblyPrefixForumId(null), null);
  for (const value of [0, -1, 1.5, "x", "1 OR 1=1", {}, null, undefined]) {
    assert.throws(() => validateAssemblyPrefixId(value), AssemblyPrefixValidationError);
  }
  for (const value of [0, -2, "abc", false]) {
    assert.throws(() => validateAssemblyPrefixForumId(value), AssemblyPrefixValidationError);
  }
});
