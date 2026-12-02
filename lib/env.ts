import { readFileSync, existsSync } from "node:fs";

// Same escaping dialect as scripts/deployment-env.mjs and scripts/env-file.sh:
// double-quoted values decode Compose/dotenv escapes ($$ is a literal dollar),
// single-quoted values only unescape \' and \\.
function decodeValue(raw: string): string {
    const quote = raw.charAt(0);
    if (raw.length < 2 || (quote !== '"' && quote !== "'") || raw.charAt(raw.length - 1) !== quote)
        return raw;
    const inner = raw.slice(1, -1);
    if (quote === "'")
        return inner.replace(/\\(['\\])/g, "$1");
    let output = "";
    for (let index = 0; index < inner.length; index++) {
        const char = inner[index];
        if (char === "\\" && index + 1 < inner.length) {
            const next = inner[++index];
            output += next === "n" ? "\n" : next === "r" ? "\r" : next === "t" ? "\t" : next;
        }
        else if (char === "$" && inner[index + 1] === "$") {
            output += "$";
            index++;
        }
        else {
            output += char;
        }
    }
    return output;
}

// Minimal .env loader so the mail daemon can start without extra packages.
// Existing environment variables always win over file values.
export function loadEnv(file = ".env"): void {
    if (!existsSync(file))
        return;
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
        const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
        if (!match || match[1].startsWith("#"))
            continue;
        const value = decodeValue(match[2]);
        if (process.env[match[1]] === undefined)
            process.env[match[1]] = value;
    }
}
