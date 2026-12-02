import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
if (!process.env.DATABASE_URL) {
  const line = fs.readFileSync(".env", "utf8").split(/\r?\n/).find((item) => item.startsWith("DATABASE_URL="));
  if (line) process.env.DATABASE_URL = line.slice("DATABASE_URL=".length);
}
import { getDb, closeDb, now } from "../lib/db";
import { getImageSettings, saveImageSettings, optimizeMedia, restoreMedia, getImageStats, scanLibrary, lazyLoadAttributes } from "../lib/image-optimizer";
import { PUBLIC_MEDIA_DIR } from "../lib/media";

const prefix = `media-care-test-${Date.now()}`;
const target = path.join(PUBLIC_MEDIA_DIR, `${prefix}.jpg`);
let mediaId = 0;

async function main() {
  await getDb().execute("DELETE FROM ry_image_settings WHERE key='__settings__'");
  fs.mkdirSync(PUBLIC_MEDIA_DIR, { recursive: true });
  const noise = Buffer.alloc(1200 * 900 * 3);
  for (let i = 0; i < noise.length; i++) noise[i] = Math.floor(Math.random() * 256);
  await sharp(noise, { raw: { width: 1200, height: 900, channels: 3 } }).jpeg({ quality: 95 }).toFile(target);
  const before = fs.statSync(target).size;

  mediaId = Number((await getDb().execute(
    "INSERT INTO media (filename,stored_name,mime,size,width,height,alt,caption,title,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
    `${prefix}.jpg`, path.basename(target), "image/jpeg", before, 1200, 900, "", "", `${prefix} image`, now(),
  )).id);

  const defaults = await getImageSettings();
  assert.equal(defaults.level, 0);
  const saved = await saveImageSettings({ level: 1, backup: true, webp: true, resize: true, maxWidth: 800, maxHeight: 800 });
  assert.equal(saved.level, 1);
  assert.equal(saved.backup, true);

  const result = await optimizeMedia(mediaId);
  assert.equal(result.status, "optimized", `optimization failed: ${result.detail}`);
  assert.ok(result.saved > 0, "expected a smaller file");
  assert.ok(result.formats.includes("webp"), "expected a WebP derivative");
  const asset = await getDb().one("SELECT * FROM ry_image_assets WHERE media_id=$1", mediaId);
  assert.equal(Number(asset.original_bytes), before);
  assert.equal(Number(asset.level), 1);
  assert.ok(asset.backup_path);
  assert.equal(Number((await getDb().one("SELECT width FROM media WHERE id=$1", mediaId)).width) <= 800, true);

  const stats = await getImageStats();
  assert.ok(stats.totalSavedBytes >= result.saved);
  assert.ok(stats.formatCounts.webp >= 1);
  const scan = await scanLibrary();
  assert.ok(scan.imageCount >= 1);

  const restored = await restoreMedia(mediaId);
  assert.equal(restored.restored, true);
  assert.equal(fs.statSync(target).size, before, "restored file must match original bytes");
  assert.equal((await getDb().many("SELECT * FROM ry_image_formats WHERE media_id=$1", mediaId)).length, 0);

  await saveImageSettings({ lazyLoad: true });
  const delivery = lazyLoadAttributes(await getImageSettings());
  assert.equal(delivery.loading, "lazy");
  console.log("PASS settings defaults and persistence");
  console.log("PASS local compression with measurable savings");
  console.log("PASS resize and WebP derivative");
  console.log("PASS stats and library scan");
  console.log("PASS backup restore and generated format cleanup");
  console.log("PASS delivery attributes");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (mediaId) {
    await getDb().execute("DELETE FROM ry_image_formats WHERE media_id=$1", mediaId);
    await getDb().execute("DELETE FROM ry_image_assets WHERE media_id=$1", mediaId);
    await getDb().execute("DELETE FROM media WHERE id=$1", mediaId);
  }
  fs.rmSync(target, { force: true });
  const backups = fs.existsSync(path.join(process.cwd(), "data", "image-backups")) ? fs.readdirSync(path.join(process.cwd(), "data", "image-backups")) : [];
  for (const name of backups.filter((item) => item.startsWith(`${mediaId}-`))) fs.rmSync(path.join(process.cwd(), "data", "image-backups", name), { force: true });
  const formats = fs.existsSync(path.join(process.cwd(), "data", "image-formats")) ? fs.readdirSync(path.join(process.cwd(), "data", "image-formats")) : [];
  for (const name of formats.filter((item) => item.startsWith(`${mediaId}.`))) fs.rmSync(path.join(process.cwd(), "data", "image-formats", name), { force: true });
  await closeDb();
});
