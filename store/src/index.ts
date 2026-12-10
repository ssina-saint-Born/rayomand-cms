// Entry point: run the vendor storefront service.
//   node dist/index.js --http [--host H --port P]
import { serveStore, configFromEnv } from "./server.js";
import { LicenseStore, DownloadTokens } from "./license.js";

const argv = process.argv.slice(2);
const config = configFromEnv(process.env);
for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if ((flag === "--port" || flag === "--host") && argv[i + 1] !== undefined) {
        const value = argv[++i];
        if (flag === "--port") config.port = Number(value) || config.port;
        else config.host = value;
    }
}

const store = new LicenseStore(config.dataFile);
const tokens = new DownloadTokens();
const server = await serveStore(config, { store, tokens });
console.error(`[rayomand-theme-store] listening on http://${config.host}:${config.port} (packages: ${config.packagesDir}, data: ${config.dataFile})`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => { server.close(() => process.exit(0)); });
}