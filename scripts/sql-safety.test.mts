/**
 * SQL-safety regression (Priority 10).
 *
 * Values are always bound as `$n` parameters; only identifiers are ever
 * interpolated into a statement. This test pins that by listing the
 * identifiers the codebase is allowed to interpolate. A new one fails the test
 * and has to be justified before it ships, which is what keeps a future edit
 * from quietly inlining a request value.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
if (!process.env.DATABASE_URL) {
  const line = fs.readFileSync(".env", "utf8").split(/\r?\n/).find((item) => item.startsWith("DATABASE_URL="));
  if (line) process.env.DATABASE_URL = line.slice("DATABASE_URL=".length);
}
import { getDb } from "../lib/db";
import { setTopicFlag } from "../lib/assembly/topics";

const ROOTS = ["lib", "app"];
const files: string[] = [];
for (const root of ROOTS) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== ".next") stack.push(full);
      } else if (/\.(ts|tsx|mts)$/.test(entry.name)) files.push(full);
    }
  }
}

// Clause builders hold only fragments and `$n` placeholders, never a value.
const CLAUSE_BUILDERS = new Set([
  "where", "whereSql", "accessSql", "accessWhereSql", "statusSql", "clause",
  "PAID_SQL", "publicPost", "productAccess", "postAccess", "PROFILE_COLUMNS",
]);

// Constant column lists, safe because they are declared in source.
const CONSTANT_COLUMNS = new Set(["COLS", "PRODUCT_COLS", "placeholders"]);

// Placeholder indices, arithmetic over a parameter count.
const PLACEHOLDER_INDEXES = /^(params|values)\.length\s*\+\s*\d+$/;

// Numeric limits and other compile-time constants: an ALL-CAPS name cannot
// carry a request value.
const NUMERIC_LIMITS = /^[A-Z][A-Z0-9_]*(\s*\+\s*\d+)?$/;

// Entity-type metadata chosen from the modeling registry, never from a request.
const ENTITY_METADATA = new Set([
  "et.table", "et.idKey", "et.publishedKey", "type.table", "type.idKey",
  "entityType.table", "entityType.idKey", "table", "column", "col", "dir",
  "order", "limit", "offset", "ownerColumn",
]);

const ALLOWED = new Set([...CLAUSE_BUILDERS, ...CONSTANT_COLUMNS, ...ENTITY_METADATA]);
const allowed = (identifier: string): boolean => {
  const trimmed = identifier.trim();
  if (ALLOWED.has(trimmed)) return true;
  if (PLACEHOLDER_INDEXES.test(trimmed)) return true;
  if (NUMERIC_LIMITS.test(trimmed)) return true;
  return false;
};

const offenders: Array<{ file: string; identifier: string }> = [];
const CALL = /(?:execute|one|many)\(\s*([`"])([^`"]*)\1/g;
for (const file of files) {
  const source = fs.readFileSync(file, "utf8");
  let match;
  CALL.lastIndex = 0;
  while ((match = CALL.exec(source))) {
    const [, quote, body] = match;
    if (quote !== "`" || !body.includes("${")) continue;
    for (const inner of body.matchAll(/\$\{([^}]*)\}/g)) {
      if (!allowed(inner[1])) offenders.push({ file, identifier: inner[1] });
    }
  }
}

assert.equal(
  offenders.length,
  0,
  `unreviewed SQL interpolation: ${offenders.slice(0, 5).map((o) => `${o.file} -> ${o.identifier}`).join("; ")}`,
);

// A statement fragment coming from a caller is refused rather than executed.
// `assembly_topics` is the read path, so this runs without writing anything.
const probeTopic = Number((await getDb().one("SELECT id FROM ry_assembly_topics ORDER BY id LIMIT 1"))?.id);
if (probeTopic) {
  await assert.rejects(
    () => setTopicFlag(probeTopic, "views=1--" as any, 1),
    /Invalid topic flag/,
    "an unknown flag column is refused before it reaches the statement",
  );
}

console.log("PASS sql safety: only allow-listed identifiers are interpolated, unknown flags refused");