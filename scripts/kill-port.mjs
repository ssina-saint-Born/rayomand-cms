import { execSync } from "node:child_process";

let out = "";
try {
  out = execSync("netstat -ano", { encoding: "utf8" });
} catch {
  process.exit(0);
}

const pids = [...new Set(
  out.split(/\r?\n/)
    .filter((l) => l.includes(":3000") && l.includes("LISTENING"))
    .map((l) => l.trim().split(/\s+/).pop())
    .filter(Boolean),
)];

for (const pid of pids) {
  try { execSync(`taskkill /PID ${pid} /F`, { stdio: "ignore" }); } catch { /* already gone */ }
}
console.log("killed", pids.join(",") || "none");