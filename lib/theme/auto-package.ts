import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
    PackageError,
    cmsMajor,
    parsePackage,
    readZip,
    safeEntryName,
    sha256,
    type ParsedPackage,
    type PackageManifest,
} from "./package";
import {
    CONTRACT_MISMATCH_RULES,
    buildAiFixPrompt,
    detectFrontendStack,
    matchesPublicApiPath,
    type ContractWarning,
    type FrontendStackProfile,
} from "./public-api-contract";

const execFileAsync = promisify(execFile);

const EXCLUDED_NAMES = new Set([".DS_Store", "Thumbs.db", ".gitignore", "desktop.ini"]);
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const INSTALL_TIMEOUT_MS = 180_000;
const BUILD_TIMEOUT_MS = 120_000;
const BUILD_OUTPUT_TAIL = 1200;

export type AutoPackageMode = "rayomand" | "static_raw" | "source_spa";

export interface AutoPackageConfirmation {
    needs_confirmation: true;
    reason: "source_build";
    message: string;
    /** Advisory API-contract warnings, never blocking the workflow. */
    warnings: ContractWarning[];
}

export interface AutoPackageRejection {
    needs_confirmation: false;
    rejected: true;
    code: "contract_mismatch";
    message: string;
    warnings: ContractWarning[];
    fix_prompt: string;
    stack?: FrontendStackProfile;
}

export type AutoPackageResult =
    | { needs_confirmation: false; rejected?: false; mode: AutoPackageMode; pkg: ParsedPackage; warnings: ContractWarning[] }
    | AutoPackageRejection
    | AutoPackageConfirmation;

function isJunkPath(rel: string): boolean {
    const base = rel.split("/").pop() || "";
    return EXCLUDED_NAMES.has(base) || rel === "__MACOSX" || rel.startsWith("__MACOSX/");
}

function filterJunk(files: Map<string, Buffer>): Map<string, Buffer> {
    const out = new Map<string, Buffer>();
    for (const [name, data] of files) {
        if (isJunkPath(name))
            continue;
        out.set(name, data);
    }
    return out;
}

/** Strip one shared top-level wrapper folder (e.g. "my-app/index.html") if present. */
export function detectSingleRootWrapper(files: Map<string, Buffer>): Map<string, Buffer> {
    const cleaned = filterJunk(files);
    if (!cleaned.size)
        return cleaned;
    let root: string | null = null;
    for (const name of cleaned.keys()) {
        const slash = name.indexOf("/");
        if (slash <= 0)
            return cleaned;
        const first = name.slice(0, slash);
        if (root === null)
            root = first;
        else if (root !== first)
            return cleaned;
    }
    if (!root)
        return cleaned;
    const prefix = `${root}/`;
    const out = new Map<string, Buffer>();
    for (const [name, data] of cleaned)
        out.set(name.slice(prefix.length), data);
    return out;
}

export function deriveSlug(fileName: string, fallbackPkgName?: string): string {
    const clean = (raw: string) => raw
        .trim()
        .toLowerCase()
        .replace(/\.zip$/i, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64)
        .replace(/-+$/g, "");
    const candidates = [clean(fileName || ""), clean(fallbackPkgName || "")];
    for (const candidate of candidates) {
        if (/^[a-z0-9][a-z0-9-]{1,63}$/.test(candidate))
            return candidate;
    }
    const fallback = clean(`frontend-${Date.now()}`);
    return /^[a-z0-9][a-z0-9-]{1,63}$/.test(fallback) ? fallback : `frontend-${Date.now()}`;
}

function tailText(error: any): string {
    const raw = String(error?.stderr || error?.stdout || error?.message || error || "").trim();
    if (!raw)
        return "No output was captured.";
    if (raw.length <= BUILD_OUTPUT_TAIL)
        return raw;
    return raw.slice(raw.length - BUILD_OUTPUT_TAIL).trim();
}

function buildManifest(slug: string, entry: string, files: Map<string, Buffer>): ParsedPackage {
    const hashes: Record<string, string> = {};
    for (const [name, data] of files)
        hashes[name] = sha256(data);
    const manifest: PackageManifest = {
        format: 1,
        slug,
        name: slug,
        version: "1.0.0",
        install_class: "t2",
        cms_major: cmsMajor(),
        entry,
        files: hashes,
    };
    return { manifest, files, theme: null };
}

function staticFromFiles(normalized: Map<string, Buffer>, fileName: string): ParsedPackage {
    const slug = deriveSlug(fileName);
    const files = new Map<string, Buffer>();
    for (const [name, data] of normalized) {
        if (name === "config.js")
            continue;
        files.set(name, data);
    }
    if (!files.has("index.html"))
        throw new PackageError("The ZIP does not contain an index.html at its root.", "entry");
    return buildManifest(slug, "index.html", files);
}

function writeSourceFiles(dir: string, files: Map<string, Buffer>): void {
    for (const [rawName, data] of files) {
        const name = safeEntryName(rawName);
        if (!name || name === "manifest.json")
            continue;
        const target = path.resolve(dir, name);
        const rel = path.relative(dir, target);
        if (!rel || rel.startsWith("..") || path.isAbsolute(rel))
            throw new PackageError(`Unsafe path in package: ${rawName}`, "path");
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, data, { mode: 0o644 });
    }
}

function collectBuiltFiles(dir: string, base = ""): Map<string, Buffer> {
    const out = new Map<string, Buffer>();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = base ? `${base}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            if (rel === "__MACOSX" || isJunkPath(rel))
                continue;
            for (const [name, data] of collectBuiltFiles(full, rel))
                out.set(name, data);
            continue;
        }
        if (!entry.isFile() || isJunkPath(rel) || rel === "config.js")
            continue;
        const stat = fs.statSync(full);
        if (stat.size > MAX_FILE_BYTES)
            throw new PackageError(`Built file is larger than the 64 MB limit: ${rel}`, "size");
        out.set(rel, fs.readFileSync(full));
    }
    return out;
}

async function runNpm(args: string[], cwd: string, timeout: number, reason: string, env: NodeJS.ProcessEnv): Promise<void> {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    try {
        await execFileAsync(npm, args, {
            cwd,
            timeout,
            maxBuffer: 10 * 1024 * 1024,
            encoding: "utf8",
            windowsHide: true,
            env,
        });
    }
    catch (error: any) {
        throw new PackageError(`npm ${args.join(" ")} failed: ${tailText(error)}`, reason);
    }
}

async function buildSourcePackage(fileName: string, normalized: Map<string, Buffer>, pkgJson: any): Promise<ParsedPackage> {
    const buildScript = pkgJson?.scripts && typeof pkgJson.scripts === "object" ? pkgJson.scripts.build : undefined;
    if (typeof buildScript !== "string" || !buildScript.trim())
        throw new PackageError("The ZIP contains package.json but no build script (\"scripts.build\").", "build");
    const slug = deriveSlug(fileName, typeof pkgJson?.name === "string" ? pkgJson.name : undefined);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ry-fe-build-"));
    try {
        const npmHome = path.join(tempDir, ".npm-home");
        const npmCache = path.join(tempDir, ".npm-cache");
        const npmLogs = path.join(tempDir, ".npm-logs");
        for (const dir of [npmHome, npmCache, npmLogs])
            fs.mkdirSync(dir, { recursive: true });
        const buildEnv: NodeJS.ProcessEnv = {
            ...process.env,
            CI: "1",
            HOME: npmHome,
            npm_config_cache: npmCache,
            npm_config_logs_dir: npmLogs,
            npm_config_update_notifier: "false",
            npm_config_audit: "false",
            npm_config_fund: "false",
            TMPDIR: tempDir,
        };
        writeSourceFiles(tempDir, normalized);
        try {
            await runNpm(["install", "--no-audit", "--no-fund"], tempDir, INSTALL_TIMEOUT_MS, "install", buildEnv);
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!/ERESOLVE|Conflicting peer dependency|could not resolve dependency/i.test(message))
                throw error;
            await runNpm(["install", "--no-audit", "--no-fund", "--legacy-peer-deps"], tempDir, INSTALL_TIMEOUT_MS, "install", buildEnv);
        }
        await runNpm(["run", "build"], tempDir, BUILD_TIMEOUT_MS, "build", buildEnv);
        const stack = detectStackFromFiles(normalized, { mode: "source_spa" });
        const candidates: string[] = [];
        for (const candidate of [...stack.outputDirs, "dist", "build", "out", ".output/public"]) {
            if (!candidates.includes(candidate))
                candidates.push(candidate);
        }
        let outputDir: string | null = null;
        for (const candidate of candidates) {
            const dir = path.resolve(tempDir, candidate);
            const rel = path.relative(tempDir, dir);
            if (!rel || rel.startsWith("..") || path.isAbsolute(rel))
                continue;
            if (fs.existsSync(path.join(dir, "index.html"))) {
                outputDir = dir;
                break;
            }
        }
        if (!outputDir && stack.id === "angular") {
            const distDir = path.resolve(tempDir, "dist");
            if (fs.existsSync(distDir)) {
                for (const entry of fs.readdirSync(distDir, { withFileTypes: true })) {
                    if (!entry.isDirectory() || entry.isSymbolicLink())
                        continue;
                    const subdir = path.resolve(distDir, entry.name);
                    const subRel = path.relative(tempDir, subdir);
                    if (!subRel || subRel.startsWith("..") || path.isAbsolute(subRel))
                        continue;
                    for (const nested of ["browser", ""]) {
                        const dir = path.resolve(subdir, nested);
                        const rel = path.relative(tempDir, dir);
                        if (!rel || rel.startsWith("..") || path.isAbsolute(rel))
                            continue;
                        if (fs.existsSync(path.join(dir, "index.html"))) {
                            outputDir = dir;
                            break;
                        }
                    }
                    if (outputDir)
                        break;
                }
            }
        }
        if (!outputDir) {
            const patterns = candidates.map((dir) => `${dir}/index.html`);
            if (stack.id === "angular")
                patterns.push("dist/<project>/browser/index.html", "dist/<project>/index.html");
            throw new PackageError(`The build finished but no index.html was found in the expected output (${patterns.join(", ")}).`, "build_output");
        }
        const files = collectBuiltFiles(outputDir);
        if (!files.has("index.html"))
            throw new PackageError("The build output does not contain index.html.", "build_output");
        return buildManifest(slug, "index.html", files);
    }
    finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}

const SCANABLE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".html", ".htm", ".vue", ".svelte", ".astro"]);
const MAX_SCANNED_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_SCANNED_BYTES = 16 * 1024 * 1024;
const MAX_CONTRACT_WARNINGS = 15;
const MAX_WARNING_LINES = 20;

/**
 * Strict scan of an uploaded frontend's readable source files against the
 * verified Rayomand public API contract (see ./public-api-contract). It flags
 * referenced `/api/public/*` paths that match no real endpoint and known
 * wrong-field / camelCase mistakes, with file and approximate line.
 *
 * FAIL-CLOSED: an unexpected internal scan error throws PackageError so the
 * caller blocks installation rather than silently bypassing the gate.
 */
export function scanFrontendContract(files: Map<string, Buffer>): ContractWarning[] {
    const warnings = new Map<string, ContractWarning>();
    const seenOccurrences = new Set<string>();
    let totalScannedBytes = 0;
    try {
        const pathRule = CONTRACT_MISMATCH_RULES.find((r) => r.kind === "wrong-path")!;
        const record = (id: string, summary: string, file: string, line: number, fixInstruction: string): boolean => {
            const key = `${id}\0${file}\0${summary}`;
            const occurrence = `${key}\0${line}`;
            if (seenOccurrences.has(occurrence))
                return false;
            const existing = warnings.get(key);
            if (!existing) {
                if (warnings.size >= MAX_CONTRACT_WARNINGS)
                    return true;
                warnings.set(key, {
                    id,
                    severity: "warning",
                    summary,
                    file,
                    line,
                    lines: [line],
                    count: 1,
                    fixInstruction,
                });
                seenOccurrences.add(occurrence);
                return false;
            }
            seenOccurrences.add(occurrence);
            existing.count = (existing.count ?? 1) + 1;
            const lines = existing.lines ?? (existing.line != null ? [existing.line] : []);
            if (!lines.includes(line) && lines.length < MAX_WARNING_LINES)
                lines.push(line);
            lines.sort((a, b) => a - b);
            existing.lines = lines;
            if (lines.length)
                existing.line = lines[0];
            return false;
        };
        scanLoop:
        for (const [name, data] of files) {
            const lower = name.toLowerCase();
            if (lower.includes("node_modules/") || lower.includes("node_modules\\") || lower.endsWith(".map"))
                continue;
            const dot = lower.lastIndexOf(".");
            if (dot < 0 || !SCANABLE_EXTENSIONS.has(lower.slice(dot)))
                continue;
            if (data.length > MAX_SCANNED_FILE_BYTES)
                continue; // large minified bundles are skipped
            if (data.includes(0))
                continue; // binary file mislabeled with a text extension
            if (totalScannedBytes + data.length > MAX_TOTAL_SCANNED_BYTES)
                break scanLoop; // bound synchronous scan work per upload
            totalScannedBytes += data.length;
            const text = data.toString("utf8");
            const lines = text.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                // Referenced /api/public/* paths that no route implements ------
                pathRule.match.lastIndex = 0;
                let m: RegExpExecArray | null;
                while ((m = pathRule.match.exec(line))) {
                    // Only string/template-literal literals count as fetches; this
                    // skips docs URLs such as "https://cms.example/api/public/…".
                    const prev = m.index > 0 ? line[m.index - 1] : "";
                    if (prev !== '"' && prev !== "'" && prev !== "`" && prev !== "(")
                        continue;
                    // Split keeps the leading "api"/"public"; matchesPublicApiPath
                    // normalizes both sides, so pass the raw segments through.
                    const segments = m[0].split("/").filter(Boolean);
                    if (!segments.length || matchesPublicApiPath(segments))
                        continue;
                    const rawPath = m[0].endsWith("${") ? `${m[0]}…` : m[0];
                    const summary = `${pathRule.summary} Used: "${rawPath}".`;
                    if (record("unknown-endpoint", summary, name, i + 1, pathRule.fixInstruction))
                        break scanLoop;
                }
                // Known wrong fields / camelCase on public responses ------------
                for (const rule of CONTRACT_MISMATCH_RULES) {
                    if (rule.kind === "wrong-path")
                        continue;
                    rule.match.lastIndex = 0;
                    if (rule.match.test(line)) {
                        if (record(rule.id, rule.summary, name, i + 1, rule.fixInstruction))
                            break scanLoop;
                    }
                }
            }
        }
    }
    catch {
        throw new PackageError("Contract safety scan failed; installation was blocked.", "contract_scan");
    }
    return Array.from(warnings.values());
}

/**
 * Detect the frontend stack from an uploaded file map. Parses package.json
 * defensively (invalid JSON or non-objects are ignored) and delegates to the
 * pure detector in public-api-contract.
 */
export function detectStackFromFiles(
    files: Map<string, Buffer>,
    extra?: { mode?: AutoPackageMode; installClass?: string },
): FrontendStackProfile {
    let packageJson: Record<string, unknown> | null = null;
    const raw = files.get("package.json");
    if (raw) {
        try {
            const parsed = JSON.parse(raw.toString("utf8"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
                packageJson = parsed as Record<string, unknown>;
        }
        catch {
            // Invalid package.json: fall back to file-path detection.
        }
    }
    return detectFrontendStack({
        filePaths: files.keys(),
        packageJson,
        installClass: extra?.installClass,
        mode: extra?.mode,
    });
}

function contractRejection(warnings: ContractWarning[], stack?: FrontendStackProfile): AutoPackageRejection {
    return {
        needs_confirmation: false,
        rejected: true,
        code: "contract_mismatch",
        message: `Installation blocked: the frontend does not match the Rayomand Public API contract (${warnings.length} issue${warnings.length === 1 ? "" : "s"}).`,
        warnings,
        fix_prompt: buildAiFixPrompt(warnings, { stack }),
        stack,
    };
}

export async function prepareUploadPackage(
    buffer: Buffer,
    fileName: string,
    confirmSourceBuild: boolean,
): Promise<AutoPackageResult> {
    const raw = readZip(buffer);
    if (raw.has("manifest.json")) {
        const warnings = scanFrontendContract(raw);
        if (warnings.length)
            return contractRejection(warnings, detectStackFromFiles(raw, { mode: "rayomand" }));
        const pkg = parsePackage(buffer);
        return { needs_confirmation: false, mode: "rayomand", pkg, warnings };
    }

    const normalized = detectSingleRootWrapper(raw);
    if (normalized.has("manifest.json")) {
        // A manifest nested inside a wrapper folder cannot be pre-checked here;
        // reject clearly rather than guessing.
        throw new PackageError("manifest.json must be at the top level of the ZIP.", "manifest");
    }

    if (normalized.has("package.json")) {
        let pkgJson: any;
        try {
            pkgJson = JSON.parse(normalized.get("package.json")!.toString("utf8"));
        }
        catch {
            throw new PackageError("package.json is not valid JSON.", "package");
        }
        const buildScript = pkgJson?.scripts && typeof pkgJson.scripts === "object" ? pkgJson.scripts.build : undefined;
        if (typeof buildScript !== "string" || !buildScript.trim())
            throw new PackageError("The ZIP contains package.json but no build script (\"scripts.build\").", "build");
        const stack = detectStackFromFiles(normalized, { mode: "source_spa" });
        const warnings = scanFrontendContract(normalized);
        if (warnings.length)
            return contractRejection(warnings, stack);
        if (!confirmSourceBuild) {
            return {
                needs_confirmation: true,
                reason: "source_build",
                message: `This ZIP contains ${stack.label} source code (package.json). It will be built with \`npm install && npm run build\` into a static T2 frontend and then installed. This may take 1–2 minutes.`,
                warnings,
            };
        }
        const pkg = await buildSourcePackage(fileName, normalized, pkgJson);
        return { needs_confirmation: false, mode: "source_spa", pkg, warnings };
    }

    if (normalized.has("index.html")) {
        const warnings = scanFrontendContract(normalized);
        if (warnings.length)
            return contractRejection(warnings, detectStackFromFiles(normalized, { mode: "static_raw" }));
        const pkg = staticFromFiles(normalized, fileName);
        return { needs_confirmation: false, mode: "static_raw", pkg, warnings };
    }

    throw new PackageError("Unrecognized ZIP: expected manifest.json, or a static build with index.html, or a source project with package.json.", "detect");
}
