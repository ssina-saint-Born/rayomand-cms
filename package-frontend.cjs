/**
 * Build a front-end package ZIP that Rayomand CMS accepts.
 *
 *   node package-frontend.cjs ./my-frontend --slug my-frontend --name "My Frontend"
 *
 * Reads the built site from the directory, computes the SHA-256 of every file,
 * writes manifest.json, and produces a ZIP with correct hashes. Use
 * --dry-run to print the manifest without writing anything.
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const PACKAGE_FORMAT = 1;
const CMS_MAJOR = Number((process.env.CMS_VERSION || "1.0.0").split(".")[0]) || 1;

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index > -1 && process.argv[index + 1]) return process.argv[index + 1];
  return fallback;
}

function usage() {
  console.error(`Usage:
  node package-frontend.cjs <built-frontend-dir> --slug <slug> --name "<name>" [options]

Options:
  --slug <slug>            lowercase letters, digits and hyphens; 2-64 chars, must start with a letter or digit
  --name <name>            display name shown in Appearance
  --version <version>      package version (default 1.0.0)
  --description <text>     one line about the front-end
  --install-class <t1|t2>  t1 = declarative theme (needs theme.json),
                           t2 = prebuilt static front-end (default)
  --entry <file>           entry file inside the package, e.g. index.html (default for t2/t1)
  --out <path>             output ZIP path (default ./<slug>.zip)
  --dry-run                print the manifest and exit without writing
  -h, --help               show this help
`);
  process.exit(index => index);
}

const positional = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const source = positional[0];
if (!source || process.argv.includes("-h") || process.argv.includes("--help")) {
  usage(source ? 0 : 1);
}

const slug = arg("slug", "");
if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(slug)) {
  console.error(`--slug is required and must match /^[a-z0-9][a-z0-9-]{1,63}$/. Got: "${slug}"`);
  process.exit(1);
}

const name = arg("name", slug);
const version = arg("version", "1.0.0");
const description = arg("description", "");
const installClass = arg("install-class", "t2");
const entry = arg("entry", "index.html");
const out = path.resolve(arg("out", `${slug}.zip`));
const dryRun = process.argv.includes("--dry-run");

if (!["t1", "t2"].includes(installClass)) {
  console.error(`--install-class must be t1 or t2. Got: "${installClass}"`);
  process.exit(1);
}

// Files that must not ship inside the package.
const EXCLUDED = new Set([".DS_Store", "Thumbs.db", ".gitignore", "desktop.ini"]);
const MAX_FILE = 64 * 1024 * 1024;

function collect(dir, base = "") {
  const out = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    const rel = base ? `${base}/${item.name}` : item.name;
    if (item.isDirectory()) {
      out.push(...collect(full, rel));
      continue;
    }
    if (!item.isFile() || EXCLUDED.has(item.name) || item.name === "manifest.json") continue;
    const size = fs.statSync(full).size;
    if (size > MAX_FILE) {
      console.error(`File is larger than the 64 MB per-file limit: ${rel}`);
      process.exit(1);
    }
    out.push(rel);
  }
  return out;
}

const files = [];
for (const rel of collect(path.resolve(source))) {
  if (rel !== "config.js") files.push(rel);
}
files.sort();

if (installClass === "t2" && !files.includes(entry)) {
  console.error(`The entry file "${entry}" was not found in ${source}. The package needs it.`);
  process.exit(1);
}
if (installClass === "t1") {
  if (!files.includes("theme.json")) {
    console.error('A t1 (declarative) package needs a theme.json at the top level.');
    process.exit(1);
  }
  const theme = JSON.parse(fs.readFileSync(path.resolve(source, "theme.json"), "utf8"));
  if (theme.slug !== slug) {
    console.error(`theme.json slug "${theme.slug}" does not match --slug "${slug}". They must be equal.`);
    process.exit(1);
  }
}

const hashes = {};
for (const rel of files) {
  hashes[rel] = crypto.createHash("sha256").update(fs.readFileSync(path.resolve(source, rel))).digest("hex");
}

const manifest = {
  format: PACKAGE_FORMAT,
  slug,
  name,
  version,
  install_class: installClass,
  cms_major: installClass === "t2" ? CMS_MAJOR : CMS_MAJOR,
  description: description || undefined,
  author: arg("author", "") || undefined,
  license: "free",
  entry: installClass === "t2" ? entry : "theme.json",
  files: hashes,
};

if (dryRun) {
  console.log(JSON.stringify(manifest, null, 2));
  process.exit(0);
}

const staging = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "pkg-"));
for (const rel of files) {
  const target = path.join(staging, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.resolve(source, rel), target);
}
fs.writeFileSync(path.join(staging, "manifest.json"), JSON.stringify(manifest, null, 2));

fs.rmSync(out, { force: true });
execFileSync("powershell.exe", [
  "-NoProfile", "-Command",
  `Compress-Archive -Path '${staging}\\*' -DestinationPath '${out}' -Force`,
], { stdio: "pipe" });
fs.rmSync(staging, { recursive: true, force: true });

const size = fs.statSync(out).size;
console.log(`package written: ${out}`);
console.log(`  files: ${files.length}`);
console.log(`  size : ${(size / 1024).toFixed(1)} KB`);
console.log(`  slug : ${slug} (${installClass})`);
console.log(`\nUpload it in Appearance → Buy & install → Install from a file.`);