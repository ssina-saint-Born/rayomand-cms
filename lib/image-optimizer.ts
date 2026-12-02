import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { getDb, now } from "./db";

function safeInvalidateMedia(): Promise<void> {
  return invalidateMediaCache().catch(() => undefined);
}
import { getMedia, listMedia, mediaFilePath, invalidateMediaCache } from "./media";
import { ROLE_RANK, type User } from "./types";

export const IMAGE_BACKUP_DIR = path.join(process.cwd(), "data", "image-backups");
export const IMAGE_FORMAT_DIR = path.join(process.cwd(), "data", "image-formats");

export interface ImageSettings {
  auto: boolean;
  level: number;
  stripMetadata: boolean;
  resize: boolean;
  maxWidth: number;
  maxHeight: number;
  preserveOriginal: boolean;
  backup: boolean;
  webp: boolean;
  avif: boolean;
  lazyLoad: boolean;
  lazyBackgrounds: boolean;
  cdnMode: boolean;
  restExposure: boolean;
  qualityJpeg: number;
  qualityWebp: number;
  qualityAvif: number;
}

export const IMAGE_SETTINGS_DEFAULTS: ImageSettings = {
  auto: true,
  level: 0,
  stripMetadata: true,
  resize: false,
  maxWidth: 2560,
  maxHeight: 2560,
  preserveOriginal: false,
  backup: false,
  webp: true,
  avif: false,
  lazyLoad: false,
  lazyBackgrounds: true,
  cdnMode: false,
  restExposure: false,
  qualityJpeg: 82,
  qualityWebp: 80,
  qualityAvif: 60,
};

const LEVEL_QUALITY: Record<number, { jpeg: number; webp: number; avif: number }> = {
  0: { jpeg: 90, webp: 88, avif: 70 },
  1: { jpeg: 75, webp: 72, avif: 55 },
  2: { jpeg: 60, webp: 58, avif: 45 },
};

function ensureDirs(): void {
  fs.mkdirSync(IMAGE_BACKUP_DIR, { recursive: true });
  fs.mkdirSync(IMAGE_FORMAT_DIR, { recursive: true });
}

export async function getImageSettings(): Promise<ImageSettings> {
  const row = await getDb().one("SELECT value FROM ry_image_settings WHERE key='__settings__'");
  const stored = row ? JSON.parse(row.value) as Partial<ImageSettings> : {};
  const result = { ...IMAGE_SETTINGS_DEFAULTS, ...stored };
  result.level = Math.max(0, Math.min(2, Math.trunc(result.level)));
  return result;
}

export async function saveImageSettings(input: Partial<ImageSettings>): Promise<ImageSettings> {
  const current = await getImageSettings();
  const next: ImageSettings = { ...current };
  for (const key of Object.keys(IMAGE_SETTINGS_DEFAULTS) as Array<keyof ImageSettings>) {
    if (input[key] !== undefined) (next as unknown as Record<string, unknown>)[key] = input[key];
  }
  next.level = Math.max(0, Math.min(2, Math.trunc(next.level)));
  await getDb().execute(
    "INSERT INTO ry_image_settings (key,value) VALUES ($1,$2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    "__settings__", JSON.stringify(next),
  );
  return next;
}

function isRaster(mime: string): boolean {
  return mime === "image/jpeg" || mime === "image/png" || mime === "image/webp" || mime === "image/avif" || mime === "image/tiff";
}

function qualityFor(settings: ImageSettings): { jpeg: number; webp: number; avif: number } {
  const level = LEVEL_QUALITY[settings.level] || LEVEL_QUALITY[0];
  return {
    jpeg: Math.min(level.jpeg, settings.qualityJpeg),
    webp: Math.min(level.webp, settings.qualityWebp),
    avif: Math.min(level.avif, settings.qualityAvif),
  };
}

export interface OptimizationResult {
  mediaId: number;
  title: string;
  status: "optimized" | "skipped" | "error";
  before: number;
  after: number;
  saved: number;
  detail: string;
  formats: string[];
}

export async function optimizeMedia(id: number, options: { force?: boolean; settings?: ImageSettings } = {}): Promise<OptimizationResult> {
  ensureDirs();
  const media = await getMedia(id);
  if (!media) throw new Error("Media item not found.");
  const settings = options.settings || await getImageSettings();
  const file = mediaFilePath(media);
  const before = fs.statSync(file).size;
  const base = {
    mediaId: Number(media.id), title: media.title || media.filename, before, after: before, saved: 0, formats: [] as string[],
  };
  if (!isRaster(media.mime)) return { ...base, status: "skipped", detail: "Unsupported media type" };
  const existing = await getDb().one("SELECT * FROM ry_image_assets WHERE media_id=$1", id);
  if (existing?.optimized_at && !options.force) return { ...base, after: existing.current_bytes, saved: before - existing.current_bytes, status: "skipped", detail: "Already optimized" };
  if (before > 100 * 1024 * 1024) return { ...base, status: "skipped", detail: "File exceeds the size limit" };

  try {
    let backupPath = existing?.backup_path || "";
    if (settings.backup && !backupPath) {
      backupPath = path.join(IMAGE_BACKUP_DIR, `${id}-${Date.now()}.${path.basename(file).split(".").pop() || "bin"}`);
      fs.writeFileSync(backupPath, fs.readFileSync(file));
    }
    const quality = qualityFor(settings);
    const pipeline = sharp(file, { failOn: "error", limitInputPixels: false });
    if (settings.stripMetadata) pipeline.rotate();
    let resizeInfo: sharp.Metadata | undefined;
    if (settings.resize) {
      resizeInfo = await pipeline.metadata();
      pipeline.resize({
        width: settings.maxWidth || undefined,
        height: settings.maxHeight || undefined,
        fit: "inside",
        withoutEnlargement: true,
      });
    }
    if (media.mime === "image/png") pipeline.png({ quality: quality.webp, compressionLevel: 9, palette: true });
    else if (media.mime === "image/webp") pipeline.webp({ quality: quality.webp });
    else pipeline.jpeg({ quality: quality.jpeg, mozjpeg: true });

    const temp = path.join(path.dirname(file), `.ry-tmp-${randomUUID()}`);
    await pipeline.toFile(temp);
    const after = fs.statSync(temp).size;
    if (after < before || options.force) fs.renameSync(temp, file);
    else fs.rmSync(temp, { force: true });

    const finalBytes = fs.statSync(file).size;
    const meta = await sharp(file).metadata();
    const newMime = media.mime === "image/png" ? "image/png" : media.mime === "image/webp" ? "image/webp" : "image/jpeg";
    await getDb().execute(
      `INSERT INTO ry_image_assets (media_id,original_bytes,current_bytes,original_width,original_height,width,height,mime,optimized_at,level,backup_path,error,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'',$12)
       ON CONFLICT(media_id) DO UPDATE SET
         original_bytes=CASE WHEN ry_image_assets.original_bytes=0 THEN excluded.original_bytes ELSE ry_image_assets.original_bytes END,
         current_bytes=excluded.current_bytes,
         original_width=COALESCE(ry_image_assets.original_width,excluded.original_width),
         original_height=COALESCE(ry_image_assets.original_height,excluded.original_height),
         width=excluded.width,height=excluded.height,mime=excluded.mime,optimized_at=excluded.optimized_at,
         level=excluded.level,backup_path=CASE WHEN excluded.backup_path='' THEN ry_image_assets.backup_path ELSE excluded.backup_path END,
         error='',updated_at=excluded.updated_at`,
      id, before, finalBytes, resizeInfo?.width ?? meta.width ?? null, resizeInfo?.height ?? meta.height ?? null,
      meta.width ?? null, meta.height ?? null, newMime, now(), settings.level, backupPath, now(),
    );
    await getDb().execute("UPDATE media SET size=$1,width=$2,height=$3,mime=$4 WHERE id=$5", finalBytes, meta.width ?? null, meta.height ?? null, newMime, id);
    await safeInvalidateMedia();

    const formats: string[] = [];
    for (const format of ["webp", "avif"] as const) {
      if (!settings[format]) continue;
      const target = path.join(IMAGE_FORMAT_DIR, `${id}.${format}`);
      const source = sharp(file);
      if (format === "webp") await source.webp({ quality: quality.webp }).toFile(target);
      else await source.avif({ quality: quality.avif }).toFile(target);
      const bytes = fs.statSync(target).size;
      await getDb().execute(
        `INSERT INTO ry_image_formats (media_id,format,path,bytes,width,height,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT(media_id,format) DO UPDATE SET path=excluded.path,bytes=excluded.bytes,width=excluded.width,height=excluded.height,created_at=excluded.created_at`,
        id, format, target, bytes, meta.width ?? null, meta.height ?? null, now(),
      );
      formats.push(format);
    }
    return { ...base, status: "optimized", after: finalBytes, saved: before - finalBytes, detail: after < before ? "Reduced file size" : "Re-encoded without size increase", formats };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await getDb().execute(
      `INSERT INTO ry_image_assets (media_id,original_bytes,current_bytes,mime,error,updated_at) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT(media_id) DO UPDATE SET error=excluded.error,updated_at=excluded.updated_at`,
      id, before, before, media.mime, message, now(),
    );
    return { ...base, status: "error", detail: message };
  }
}

export async function restoreMedia(id: number): Promise<{ restored: boolean; detail: string }> {
  const media = await getMedia(id);
  if (!media) throw new Error("Media item not found.");
  const asset = await getDb().one("SELECT * FROM ry_image_assets WHERE media_id=$1", id);
  if (!asset?.backup_path || !fs.existsSync(asset.backup_path)) return { restored: false, detail: "No backup available" };
  const target = mediaFilePath(media);
  const temp = path.join(path.dirname(target), `.ry-restore-${randomUUID()}`);
  fs.writeFileSync(temp, fs.readFileSync(asset.backup_path));
  fs.renameSync(temp, target);
  const meta = await sharp(fs.readFileSync(target)).metadata();
  await getDb().execute("UPDATE media SET size=$1,width=$2,height=$3,mime=$4 WHERE id=$5", fs.statSync(target).size, meta.width ?? null, meta.height ?? null, media.mime, id);
  await getDb().execute("DELETE FROM ry_image_formats WHERE media_id=$1", id);
  await getDb().execute("DELETE FROM ry_image_assets WHERE media_id=$1", id);
  await safeInvalidateMedia();
  return { restored: true, detail: "Original restored" };
}

export async function deleteGeneratedFormats(id: number): Promise<number> {
  const rows = await getDb().many("SELECT * FROM ry_image_formats WHERE media_id=$1", id);
  for (const row of rows) fs.rmSync(row.path, { force: true });
  await getDb().execute("DELETE FROM ry_image_formats WHERE media_id=$1", id);
  return rows.length;
}

export interface ImageStats {
  totalImages: number;
  optimizedImages: number;
  totalSavedBytes: number;
  totalCurrentBytes: number;
  errorCount: number;
  unoptimizedCount: number;
  formatCounts: Record<string, number>;
}

export async function getImageStats(): Promise<ImageStats> {
  const totals = await getDb().one(`
    SELECT COUNT(*)::int AS total,
      COALESCE(SUM(CASE WHEN a.optimized_at IS NOT NULL THEN 1 ELSE 0 END),0)::int AS optimized,
      COALESCE(SUM(a.original_bytes - a.current_bytes),0)::bigint AS saved,
      COALESCE(SUM(a.current_bytes),0)::bigint AS current_bytes,
      COALESCE(SUM(CASE WHEN a.error<>'' THEN 1 ELSE 0 END),0)::int AS errors
    FROM media m LEFT JOIN ry_image_assets a ON a.media_id=m.id
    WHERE m.mime LIKE 'image/%'
  `);
  const formats = await getDb().many("SELECT format, COUNT(*)::int AS n FROM ry_image_formats GROUP BY format");
  return {
    totalImages: Number(totals.total),
    optimizedImages: Number(totals.optimized),
    totalSavedBytes: Number(totals.saved),
    totalCurrentBytes: Number(totals.current_bytes),
    errorCount: Number(totals.errors),
    unoptimizedCount: Math.max(0, Number(totals.total) - Number(totals.optimized)),
    formatCounts: Object.fromEntries(formats.map((row) => [row.format, Number(row.n)])),
  };
}

export async function listImageAssets(viewer: User | null, search = ""): Promise<Array<Record<string, unknown>>> {
  if (!viewer || ROLE_RANK[viewer.role] < ROLE_RANK.author) throw new Error("Forbidden");
  const rows = await getDb().many(`
    SELECT m.id, m.filename, m.title, m.mime, m.size, a.original_bytes, a.current_bytes, a.optimized_at, a.error,
      COALESCE((SELECT string_agg(format, ',') FROM ry_image_formats f WHERE f.media_id=m.id),'') AS formats
    FROM media m LEFT JOIN ry_image_assets a ON a.media_id=m.id
    WHERE ($1='' OR m.title ILIKE '%'||$1||'%' OR m.filename ILIKE '%'||$1||'%')
    ORDER BY m.id DESC LIMIT 500
  `, search);
  const allowed = new Set((await listMedia(viewer)).map((item) => Number(item.id)));
  return rows.filter((row) => allowed.has(Number(row.id))).map((row) => ({
    ...row,
    saved: Number(row.original_bytes || row.size) - Number(row.current_bytes || row.size),
    optimized: !!row.optimized_at,
  }));
}

export async function bulkOptimize(options: { force?: boolean; limit?: number } = {}): Promise<{
  processed: number; optimized: number; skipped: number; errors: number; savedBytes: number; results: OptimizationResult[];
}> {
  const settings = await getImageSettings();
  const items = (await listMedia()).filter((item) => isRaster(item.mime)).slice(0, options.limit || 200);
  const results: OptimizationResult[] = [];
  for (const item of items) results.push(await optimizeMedia(Number(item.id), { force: options.force, settings }));
  const job = await getDb().execute(
    "INSERT INTO ry_image_jobs (kind,status,total,processed,saved_bytes,errors,created_at,updated_at) VALUES ('optimize','completed',$1,$2,$3,$4,$5,$5) RETURNING id",
    results.length, results.filter((r) => r.status === "optimized").length,
    results.reduce((sum, r) => sum + Math.max(0, r.saved), 0),
    JSON.stringify(results.filter((r) => r.status === "error").map((r) => ({ id: r.mediaId, message: r.detail }))), now(),
  );
  return {
    processed: results.length,
    optimized: results.filter((r) => r.status === "optimized").length,
    skipped: results.filter((r) => r.status === "skipped").length,
    errors: results.filter((r) => r.status === "error").length,
    savedBytes: results.reduce((sum, r) => sum + Math.max(0, r.saved), 0),
    results,
  };
}

export async function scanLibrary(): Promise<{ discovered: number; imageCount: number; needsOptimization: number }> {
  const media = (await listMedia()).filter((item) => isRaster(item.mime));
  let discovered = 0;
  for (const item of media) {
    const asset = await getDb().one("SELECT media_id FROM ry_image_assets WHERE media_id=$1", item.id);
    if (!asset) {
      const size = fs.statSync(mediaFilePath(item)).size;
      await getDb().execute(
        "INSERT INTO ry_image_assets (media_id,original_bytes,current_bytes,mime,updated_at) VALUES ($1,$2,$2,$3,$4) ON CONFLICT DO NOTHING",
        item.id, size, item.mime, now(),
      );
      discovered += 1;
    }
  }
  const stats = await getImageStats();
  return { discovered, imageCount: stats.totalImages, needsOptimization: stats.unoptimizedCount };
}

export function lazyLoadAttributes(settings: ImageSettings): { loading: string; decoding: string; backgroundAttribute: string } {
  return {
    loading: settings.lazyLoad ? "lazy" : "eager",
    decoding: settings.lazyLoad ? "async" : "auto",
    backgroundAttribute: settings.lazyBackgrounds && settings.lazyLoad ? "data-bg" : "style",
  };
}
