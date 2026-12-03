/**
 * Static SQL-safety inventory (Priority 10). Lists every identifier the
 * codebase interpolates into a SQL string, so the allow-list in
 * sql-safety.test.mts stays exact as the code changes.
 */
import fs from "node:fs";
import path from "node:path";

const ROOTS = ["lib", "app"];
const files = [];
for (const root of ROOTS) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== ".next") stack.push(full);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") || entry.name.endsWith(".mts")) {
        files.push(full);
      }
    }
  }
}

const CALL = /(?:execute|one|many)\(\s*([`"])([^`"]*)\1/g;
const found = new Map();
for (const file of files) {
  const source = fs.readFileSync(file, "utf8");
  let match;
  CALL.lastIndex = 0;
  while ((match = CALL.exec(source))) {
    const [, quote, body] = match;
    if (quote !== "`" || !body.includes("${")) continue;
    for (const inner of body.matchAll(/\$\{([^}]*)\}/g)) {
      found.set(inner[1], (found.get(inner[1]) || 0) + 1);
    }
  }
}

const sorted = [...found.entries()].sort((a, b) => b[1] - a[1]);
console.log(`${files.length} files scanned; ${sorted.length} interpolated identifiers`);
for (const [name, count] of sorted) console.log(`${String(count).padStart(4)}  ${name}`);