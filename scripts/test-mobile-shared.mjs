import path from "node:path";
import { spawnSync } from "node:child_process";

const mobileDir = path.resolve(import.meta.dirname, "..", "mobile");
const windows = process.platform === "win32";
const gradlew = windows ? "gradlew.bat" : "./gradlew";
const result = spawnSync(gradlew, [":shared:jvmTest", "--no-daemon"], {
    cwd: mobileDir,
    stdio: "inherit",
    shell: windows,
});
if (result.error) {
    console.error(`Could not start the Gradle wrapper: ${result.error.message}`);
    process.exit(1);
}
process.exit(result.status ?? 1);
