// Back-office CLI: issue, list and revoke serials. This is what the shop runs
// when an order is paid (call it from the checkout webhook), before the buyer
// ever opens their CMS.
//
//   node --import tsx src/cli.ts issue --product harbor --buyer a@b.c --sites 1
//   node --import tsx src/cli.ts list
//   node --import tsx src/cli.ts revoke --serial RAY-XXXXX-XXXXX-XXXXX
import { LicenseStore, normalizeSerial } from "./license.js";
import { configFromEnv } from "./server.js";

const store = new LicenseStore(configFromEnv().dataFile);
const [command, ...args] = process.argv.slice(2);
const values = new Map<string, string>();
for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.replace(/^--/, "");
    if (key && args[i + 1] !== undefined) values.set(key, args[i + 1]);
}

if (command === "issue") {
    const product = values.get("product");
    if (!product) {
        console.error("--product is required (the package slug, e.g. harbor)");
        process.exit(1);
    }
    const record = store.issue({
        product,
        theme: values.get("theme") || product,
        buyer: values.get("buyer") || "",
        sites: Number(values.get("sites") || 1),
        serial: values.get("serial"),
    });
    console.log(record.serial);
    process.exit(0);
}

if (command === "list") {
    for (const record of store.list()) {
        console.log([
            record.serial,
            record.revoked ? "revoked" : `${record.activations.length}/${record.sites} sites`,
            record.buyer || "-",
            record.product,
        ].join("\t"));
    }
    process.exit(0);
}

if (command === "revoke") {
    const serial = values.get("serial");
    if (!serial) {
        console.error("--serial is required");
        process.exit(1);
    }
    const record = store.revoke(normalizeSerial(serial));
    console.log(`revoked ${record.serial}`);
    process.exit(0);
}

console.error("Usage: cli.ts issue|list|revoke [--product X] [--buyer e] [--sites N] [--serial S]");
process.exit(1);