import { randomUUID } from "node:crypto";
import { getDb, now, withTransaction } from "@/lib/db";
import type {
  DiscoveryAnalysisResult,
  DiscoveryConnection,
  DiscoveryEntityKind,
  DiscoveryJob,
  DiscoveryKeyphrase,
  DiscoveryPlan,
  DiscoveryPerson,
  DiscoveryProfile,
  DiscoveryProfilePatch,
  DiscoveryRedirect,
  DiscoveryRepresentation,
  DiscoverySchemaBinding,
  DiscoverySchemaTemplate,
  DiscoveryWatcher,
} from "./types";

const PROFILE_COLUMNS = `
  entity_kind, entity_id, seo_title, meta_description, canonical_url, breadcrumb_title,
  social_title, social_description, social_image, twitter_title, twitter_description,
  twitter_image, robots_index, robots_follow, robots_advanced, cornerstone, stale_after_days,
  schema_type, schema_json, created_at, updated_at
`;

function jsonValue(value: unknown, fallback: any = {}): any {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}

export function blankProfile(entity_kind: DiscoveryEntityKind, entity_id: number): DiscoveryProfile {
  return {
    entity_kind,
    entity_id,
    seo_title: "",
    meta_description: "",
    canonical_url: "",
    breadcrumb_title: "",
    social_title: "",
    social_description: "",
    social_image: "",
    twitter_title: "",
    twitter_description: "",
    twitter_image: "",
    robots_index: "inherit",
    robots_follow: true,
    robots_advanced: {},
    cornerstone: false,
    stale_after_days: 180,
    schema_type: "",
    schema_json: {},
  };
}

export function profileFromRow(row: any): DiscoveryProfile {
  const base = blankProfile(row.entity_kind, Number(row.entity_id));
  return {
    ...base,
    ...row,
    entity_id: Number(row.entity_id),
    robots_follow: Boolean(Number(row.robots_follow)),
    cornerstone: Boolean(Number(row.cornerstone)),
    stale_after_days: Number(row.stale_after_days ?? 180),
    robots_advanced: jsonValue(row.robots_advanced, {}),
    schema_json: jsonValue(row.schema_json, {}),
  };
}

async function legacyProfile(entity_kind: DiscoveryEntityKind, entity_id: number): Promise<DiscoveryProfile | null> {
  if (entity_kind !== "post" && entity_kind !== "page") return null;
  const rows = await getDb().many(
    `SELECT DISTINCT ON (key) key, value FROM postmeta
     WHERE post_id=$1 AND key = ANY($2::text[]) ORDER BY key, id DESC`,
    entity_id, ["seo_title", "seo_description", "seo_canonical", "seo_image", "seo_noindex"],
  );
  if (!rows.length) return null;
  const meta = Object.fromEntries(rows.map((row) => [row.key, row.value ?? ""]));
  return {
    ...blankProfile(entity_kind, entity_id),
    seo_title: meta.seo_title ?? "",
    meta_description: meta.seo_description ?? "",
    canonical_url: meta.seo_canonical ?? "",
    social_image: meta.seo_image ?? "",
    robots_index: meta.seo_noindex === "1" ? "noindex" : "inherit",
  };
}

export async function getProfile(entity_kind: DiscoveryEntityKind, entity_id: number): Promise<DiscoveryProfile | null> {
  const row = await getDb().one(
    `SELECT ${PROFILE_COLUMNS} FROM ry_discovery_profiles WHERE entity_kind=$1 AND entity_id=$2`,
    entity_kind, entity_id,
  );
  return row ? profileFromRow(row) : legacyProfile(entity_kind, entity_id);
}

export async function getProfiles(
  entities: Array<{ entity_kind: DiscoveryEntityKind; entity_id: number }>,
): Promise<Map<string, DiscoveryProfile>> {
  const result = new Map<string, DiscoveryProfile>();
  if (!entities.length) return result;
  const tuples: string[] = [];
  const params: unknown[] = [];
  for (const entity of entities) {
    params.push(entity.entity_kind, entity.entity_id);
    tuples.push(`($${params.length - 1},$${params.length})`);
  }
  const rows = await getDb().many(
    `SELECT ${PROFILE_COLUMNS} FROM ry_discovery_profiles WHERE (entity_kind, entity_id) IN (${tuples.join(",")})`,
    ...params,
  );
  for (const row of rows) {
    const profile = profileFromRow(row);
    result.set(`${profile.entity_kind}:${profile.entity_id}`, profile);
  }
  return result;
}

export async function upsertProfile(
  entity_kind: DiscoveryEntityKind,
  entity_id: number,
  patch: DiscoveryProfilePatch,
): Promise<DiscoveryProfile> {
  const previous = await getProfile(entity_kind, entity_id) ?? blankProfile(entity_kind, entity_id);
  const merged: DiscoveryProfile = {
    ...previous,
    ...patch,
    entity_kind,
    entity_id,
    seo_title: (patch.seo_title ?? previous.seo_title).slice(0, 300),
    meta_description: (patch.meta_description ?? previous.meta_description).slice(0, 1000),
    canonical_url: (patch.canonical_url ?? previous.canonical_url).slice(0, 2048),
    breadcrumb_title: (patch.breadcrumb_title ?? previous.breadcrumb_title).slice(0, 300),
    social_title: (patch.social_title ?? previous.social_title).slice(0, 300),
    social_description: (patch.social_description ?? previous.social_description).slice(0, 1000),
    social_image: (patch.social_image ?? previous.social_image).slice(0, 2048),
    twitter_title: (patch.twitter_title ?? previous.twitter_title).slice(0, 300),
    twitter_description: (patch.twitter_description ?? previous.twitter_description).slice(0, 1000),
    twitter_image: (patch.twitter_image ?? previous.twitter_image).slice(0, 2048),
    robots_index: patch.robots_index ?? previous.robots_index,
    robots_follow: patch.robots_follow ?? previous.robots_follow,
    robots_advanced: patch.robots_advanced ?? previous.robots_advanced,
    cornerstone: patch.cornerstone ?? previous.cornerstone,
    stale_after_days: Math.max(1, Math.min(3650, Number(patch.stale_after_days ?? previous.stale_after_days))),
    schema_type: (patch.schema_type ?? previous.schema_type).slice(0, 100),
    schema_json: patch.schema_json ?? previous.schema_json,
  };
  const timestamp = now();
  await withTransaction(async () => {
    await getDb().execute(
      `INSERT INTO ry_discovery_profiles (
        ${PROFILE_COLUMNS}
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19::jsonb,$20,$21
      )
      ON CONFLICT (entity_kind, entity_id) DO UPDATE SET
        seo_title=EXCLUDED.seo_title, meta_description=EXCLUDED.meta_description,
        canonical_url=EXCLUDED.canonical_url, breadcrumb_title=EXCLUDED.breadcrumb_title,
        social_title=EXCLUDED.social_title, social_description=EXCLUDED.social_description,
        social_image=EXCLUDED.social_image, twitter_title=EXCLUDED.twitter_title,
        twitter_description=EXCLUDED.twitter_description, twitter_image=EXCLUDED.twitter_image,
        robots_index=EXCLUDED.robots_index, robots_follow=EXCLUDED.robots_follow,
        robots_advanced=EXCLUDED.robots_advanced, cornerstone=EXCLUDED.cornerstone,
        stale_after_days=EXCLUDED.stale_after_days, schema_type=EXCLUDED.schema_type,
        schema_json=EXCLUDED.schema_json, updated_at=EXCLUDED.updated_at`,
      entity_kind, entity_id, merged.seo_title, merged.meta_description, merged.canonical_url,
      merged.breadcrumb_title, merged.social_title, merged.social_description, merged.social_image,
      merged.twitter_title, merged.twitter_description, merged.twitter_image, merged.robots_index,
      merged.robots_follow ? 1 : 0, JSON.stringify(merged.robots_advanced), merged.cornerstone ? 1 : 0,
      merged.stale_after_days, merged.schema_type, JSON.stringify(merged.schema_json), timestamp, timestamp,
    );
    if (entity_kind === "post" || entity_kind === "page") {
      const values: Array<[string, string]> = [
        ["seo_title", merged.seo_title],
        ["seo_description", merged.meta_description],
        ["seo_canonical", merged.canonical_url],
        ["seo_image", merged.social_image],
        ["seo_noindex", merged.robots_index === "noindex" ? "1" : ""],
      ];
      for (const [key, value] of values) {
        await getDb().execute("DELETE FROM postmeta WHERE post_id=$1 AND key=$2", entity_id, key);
        await getDb().execute("INSERT INTO postmeta (post_id,key,value) VALUES ($1,$2,$3)", entity_id, key, value);
      }
    }
  });
  return { ...merged, updated_at: timestamp };
}

export async function listKeyphrases(entity_kind: DiscoveryEntityKind, entity_id: number): Promise<DiscoveryKeyphrase[]> {
  const rows = await getDb().many(
    "SELECT * FROM ry_discovery_keyphrases WHERE entity_kind=$1 AND entity_id=$2 ORDER BY position ASC",
    entity_kind, entity_id,
  );
  return rows.map((row) => ({ ...row, synonyms: jsonValue(row.synonyms, []) }));
}

export async function countUsedKeyphrases(
  phrases: string[],
  exclude?: { entity_kind: DiscoveryEntityKind; entity_id: number },
): Promise<{ counts: Record<string, number>; details: Array<{ phrase: string; count: number; id?: number }> }> {
  const normalized = Array.from(new Set(phrases.map((phrase) => String(phrase || "").trim().toLocaleLowerCase()).filter(Boolean))).slice(0, 20);
  if (!normalized.length) return { counts: {}, details: [] };
  const rows = await getDb().many(
    `SELECT lower(trim(phrase)) AS phrase, COUNT(*)::int AS count, MIN(id)::bigint AS id
     FROM ry_discovery_keyphrases
     WHERE lower(trim(phrase)) = ANY($1::text[])
       AND NOT ($2::boolean AND entity_kind=$3 AND entity_id=$4)
     GROUP BY lower(trim(phrase))`,
    normalized, exclude ? true : false, exclude?.entity_kind ?? "", exclude?.entity_id ?? 0,
  );
  const counts: Record<string, number> = {};
  const details: Array<{ phrase: string; count: number; id?: number }> = [];
  for (const row of rows) {
    const phrase = String(row.phrase);
    counts[phrase] = Number(row.count || 0);
    details.push({ phrase, count: Number(row.count || 0), id: row.id ? Number(row.id) : undefined });
  }
  return { counts, details };
}

export async function replaceKeyphrases(
  entity_kind: DiscoveryEntityKind,
  entity_id: number,
  keyphrases: unknown,
): Promise<DiscoveryKeyphrase[]> {
  if (!Array.isArray(keyphrases)) throw new Error("Keyphrases must be an array.");
  if (keyphrases.length > 5) throw new Error("At most five keyphrases are supported.");
  const unique = new Set<string>();
  const timestamp = now();
  await withTransaction(async () => {
    await getDb().execute("DELETE FROM ry_discovery_keyphrases WHERE entity_kind=$1 AND entity_id=$2", entity_kind, entity_id);
    for (let index = 0; index < keyphrases.length; index++) {
      const raw = keyphrases[index];
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid keyphrase.");
      const item = raw as Record<string, unknown>;
      const phrase = String(item.phrase ?? "").trim();
      if (!phrase) continue;
      if (phrase.length > 191) throw new Error("A keyphrase may not exceed 191 characters.");
      const normalized = phrase.toLocaleLowerCase();
      if (unique.has(normalized)) throw new Error("Keyphrases must be unique.");
      unique.add(normalized);
      const rawSynonyms = item.synonyms ?? [];
      if (!Array.isArray(rawSynonyms) || rawSynonyms.length > 20 || rawSynonyms.some((synonym) => typeof synonym !== "string" || synonym.length > 500))
        throw new Error("Invalid keyphrase synonyms.");
      const relatedTo = item.related_to == null || item.related_to === "" ? null : Number(item.related_to);
      if (relatedTo !== null && (!Number.isSafeInteger(relatedTo) || relatedTo <= 0)) throw new Error("Invalid related keyphrase.");
      await getDb().execute(
        `INSERT INTO ry_discovery_keyphrases (entity_kind,entity_id,phrase,position,related_to,synonyms,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`,
        entity_kind, entity_id, phrase, index + 1, relatedTo,
        JSON.stringify(rawSynonyms.map((synonym) => synonym.trim()).filter(Boolean)), timestamp, timestamp,
      );
    }
  });
  return listKeyphrases(entity_kind, entity_id);
}

export async function listSchemaTemplates(): Promise<DiscoverySchemaTemplate[]> {
  const rows = await getDb().many("SELECT * FROM ry_discovery_schema_templates ORDER BY id ASC");
  return rows.map((row) => ({ ...row, template: jsonValue(row.template, {}), enabled: Boolean(Number(row.enabled)) }));
}

export async function saveSchemaTemplate(input: DiscoverySchemaTemplate): Promise<DiscoverySchemaTemplate> {
  const timestamp = now();
  if (input.id) {
    const row = await getDb().one(
      `UPDATE ry_discovery_schema_templates SET label=$1,schema_type=$2,template=$3::jsonb,enabled=$4,updated_at=$5 WHERE id=$6 RETURNING *`,
      input.label, input.schema_type, JSON.stringify(input.template), input.enabled ? 1 : 0, timestamp, input.id,
    );
    return { ...row, template: jsonValue(row.template, {}), enabled: Boolean(Number(row.enabled)) };
  }
  const row = await getDb().one(
    `INSERT INTO ry_discovery_schema_templates (machine_name,label,schema_type,template,enabled,created_at,updated_at)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7) RETURNING *`,
    input.machine_name, input.label, input.schema_type, JSON.stringify(input.template), input.enabled ? 1 : 0, timestamp, timestamp,
  );
  return { ...row, template: jsonValue(row.template, {}), enabled: Boolean(Number(row.enabled)) };
}

export async function deleteSchemaTemplate(id: number): Promise<void> {
  await getDb().execute("DELETE FROM ry_discovery_schema_templates WHERE id=$1", id);
}

export async function listSchemaBindings(entity_kind: DiscoveryEntityKind, entity_id: number): Promise<DiscoverySchemaBinding[]> {
  const rows = await getDb().many(
    "SELECT * FROM ry_discovery_schema_bindings WHERE entity_kind=$1 AND entity_id=$2 ORDER BY priority DESC,id ASC",
    entity_kind, entity_id,
  );
  return rows.map((row) => ({ ...row, properties: jsonValue(row.properties, {}), enabled: Boolean(Number(row.enabled)) }));
}

export async function listAllSchemaBindings(): Promise<DiscoverySchemaBinding[]> {
  const rows = await getDb().many("SELECT * FROM ry_discovery_schema_bindings ORDER BY priority DESC,id ASC");
  return rows.map((row) => ({ ...row, properties: jsonValue(row.properties, {}), enabled: Boolean(Number(row.enabled)) }));
}

export async function replaceSchemaBindings(
  entity_kind: DiscoveryEntityKind,
  entity_id: number,
  bindings: Omit<DiscoverySchemaBinding, "entity_kind" | "entity_id">[],
): Promise<DiscoverySchemaBinding[]> {
  const timestamp = now();
  await withTransaction(async () => {
    await getDb().execute("DELETE FROM ry_discovery_schema_bindings WHERE entity_kind=$1 AND entity_id=$2", entity_kind, entity_id);
    for (const binding of bindings) {
      await getDb().execute(
        `INSERT INTO ry_discovery_schema_bindings
         (entity_kind,entity_id,template_id,schema_type,properties,priority,enabled,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)`,
        entity_kind, entity_id, binding.template_id ?? null, binding.schema_type,
        JSON.stringify(binding.properties), binding.priority, binding.enabled ? 1 : 0, timestamp, timestamp,
      );
    }
  });
  return listSchemaBindings(entity_kind, entity_id);
}

function redirectFromRow(row: any): DiscoveryRedirect {
  return { ...row, status_code: Number(row.status_code), enabled: Boolean(Number(row.enabled)), hits: Number(row.hits ?? 0) };
}

export async function listRedirects(includeDisabled = true): Promise<DiscoveryRedirect[]> {
  const rows = await getDb().many(
    includeDisabled
      ? "SELECT * FROM ry_discovery_redirects ORDER BY priority DESC,id DESC"
      : "SELECT * FROM ry_discovery_redirects WHERE enabled=1 ORDER BY format='regex',priority DESC,id DESC",
  );
  return rows.map(redirectFromRow);
}

export async function saveRedirect(input: DiscoveryRedirect): Promise<DiscoveryRedirect> {
  const timestamp = now();
  const values = [input.origin, input.target, input.format, input.status_code, input.query_policy,
    input.append_query, input.lang, input.priority, input.enabled ? 1 : 0, timestamp];
  const row = input.id
    ? await getDb().one(
      `UPDATE ry_discovery_redirects SET origin=$1,target=$2,format=$3,status_code=$4,query_policy=$5,
       append_query=$6,lang=$7,priority=$8,enabled=$9,updated_at=$10 WHERE id=$11 RETURNING *`,
      ...values, input.id,
    )
    : await getDb().one(
      `INSERT INTO ry_discovery_redirects
       (origin,target,format,status_code,query_policy,append_query,lang,priority,enabled,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING *`,
      ...values,
    );
  return redirectFromRow(row);
}

export async function deleteRedirect(id: number): Promise<void> {
  await getDb().execute("DELETE FROM ry_discovery_redirects WHERE id=$1", id);
}

export async function listWatchers(): Promise<DiscoveryWatcher[]> {
  const rows = await getDb().many("SELECT * FROM ry_discovery_watchers ORDER BY id DESC");
  return rows.map((row) => ({ ...row, enabled: Boolean(Number(row.enabled)) }));
}

export async function saveWatcher(input: DiscoveryWatcher): Promise<DiscoveryWatcher> {
  const timestamp = now();
  const row = input.id
    ? await getDb().one(
      `UPDATE ry_discovery_watchers SET name=$1,url=$2,method=$3,expected_status=$4,interval_seconds=$5,
       enabled=$6,next_check_at=$7,updated_at=$8 WHERE id=$9 RETURNING *`,
      input.name, input.url, input.method, input.expected_status, input.interval_seconds,
      input.enabled ? 1 : 0, input.next_check_at, timestamp, input.id,
    )
    : await getDb().one(
      `INSERT INTO ry_discovery_watchers
       (name,url,method,expected_status,interval_seconds,enabled,next_check_at,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING *`,
      input.name, input.url, input.method, input.expected_status, input.interval_seconds,
      input.enabled ? 1 : 0, input.next_check_at, timestamp,
    );
  return { ...row, enabled: Boolean(Number(row.enabled)) };
}

export async function deleteWatcher(id: number): Promise<void> {
  await getDb().execute("DELETE FROM ry_discovery_watchers WHERE id=$1", id);
}

export async function getPerson(userId: number): Promise<DiscoveryPerson | null> {
  const row = await getDb().one("SELECT * FROM ry_discovery_people WHERE user_id=$1", userId);
  if (!row) return null;
  return {
    user_id: Number(row.user_id), honorific: row.honorific || "", job_title: row.job_title || "",
    employer: row.employer || "", same_as: jsonValue(row.same_as, []),
    knows_about: jsonValue(row.knows_about, []), awards: jsonValue(row.awards, []),
    languages: jsonValue(row.languages, []), birth_date: row.birth_date || "", gender: row.gender || "",
  };
}

export async function savePerson(input: DiscoveryPerson): Promise<DiscoveryPerson> {
  const timestamp = now();
  await getDb().execute(
    `INSERT INTO ry_discovery_people
      (user_id,honorific,job_title,employer,same_as,knows_about,awards,languages,birth_date,gender,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11,$11)
     ON CONFLICT (user_id) DO UPDATE SET honorific=EXCLUDED.honorific,job_title=EXCLUDED.job_title,
       employer=EXCLUDED.employer,same_as=EXCLUDED.same_as,knows_about=EXCLUDED.knows_about,
       awards=EXCLUDED.awards,languages=EXCLUDED.languages,birth_date=EXCLUDED.birth_date,
       gender=EXCLUDED.gender,updated_at=EXCLUDED.updated_at`,
    input.user_id, input.honorific, input.job_title, input.employer,
    JSON.stringify(input.same_as), JSON.stringify(input.knows_about), JSON.stringify(input.awards),
    JSON.stringify(input.languages), input.birth_date, input.gender, timestamp,
  );
  return (await getPerson(input.user_id))!;
}

export async function listRepresentations(entity_kind?: string, entity_id?: number): Promise<DiscoveryRepresentation[]> {
  const rows = entity_kind
    ? await getDb().many("SELECT * FROM ry_discovery_representations WHERE entity_kind=$1 AND entity_id=$2 ORDER BY id", entity_kind, entity_id ?? 0)
    : await getDb().many("SELECT * FROM ry_discovery_representations ORDER BY entity_kind,entity_id,id");
  return rows.map((row) => ({ ...row, data: jsonValue(row.data, {}), enabled: Boolean(Number(row.enabled)) }));
}

export async function saveRepresentation(input: DiscoveryRepresentation): Promise<DiscoveryRepresentation> {
  const timestamp = now();
  const row = input.id
    ? await getDb().one(
      `UPDATE ry_discovery_representations SET entity_kind=$1,entity_id=$2,kind=$3,data=$4::jsonb,enabled=$5,updated_at=$6 WHERE id=$7 RETURNING *`,
      input.entity_kind, input.entity_id, input.kind, JSON.stringify(input.data), input.enabled ? 1 : 0, timestamp, input.id,
    )
    : await getDb().one(
      `INSERT INTO ry_discovery_representations (entity_kind,entity_id,kind,data,enabled,created_at,updated_at)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$6)
       ON CONFLICT (entity_kind,entity_id,kind) DO UPDATE SET data=EXCLUDED.data,
         enabled=EXCLUDED.enabled,updated_at=EXCLUDED.updated_at RETURNING *`,
      input.entity_kind, input.entity_id, input.kind, JSON.stringify(input.data), input.enabled ? 1 : 0, timestamp,
    );
  return { ...row, data: jsonValue(row.data, {}), enabled: Boolean(Number(row.enabled)) };
}

export async function deleteRepresentation(id: number): Promise<void> {
  await getDb().execute("DELETE FROM ry_discovery_representations WHERE id=$1", id);
}

export async function saveAnalysis(entity_kind: string, entity_id: number, contentHash: string, result: DiscoveryAnalysisResult): Promise<void> {
  const timestamp = now();
  await getDb().execute(
    `INSERT INTO ry_discovery_analysis (entity_kind,entity_id,content_hash,analyzer_version,score,result,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$7)
     ON CONFLICT (entity_kind,entity_id) DO UPDATE SET content_hash=EXCLUDED.content_hash,
       analyzer_version=EXCLUDED.analyzer_version,score=EXCLUDED.score,result=EXCLUDED.result,updated_at=EXCLUDED.updated_at`,
    entity_kind, entity_id, contentHash, result.version, result.score, JSON.stringify(result), timestamp,
  );
}

export async function getAnalysis(entity_kind: string, entity_id: number): Promise<any | null> {
  const row = await getDb().one(
    "SELECT result FROM ry_discovery_analysis WHERE entity_kind=$1 AND entity_id=$2",
    entity_kind, entity_id,
  );
  return row ? jsonValue(row.result, null) : null;
}

export async function enqueueJob(kind: string, payload: Record<string, any>, dedupeKey?: string): Promise<DiscoveryJob> {
  const timestamp = now();
  const row = await getDb().one(
    `INSERT INTO ry_discovery_jobs (kind,payload,status,dedupe_key,next_run_at,created_at,updated_at)
     VALUES ($1,$2::jsonb,'queued',$3,$4,$4,$4)
     ON CONFLICT (dedupe_key) DO UPDATE SET payload=EXCLUDED.payload,status='queued',lease_until=NULL,last_error='',next_run_at=EXCLUDED.next_run_at,updated_at=EXCLUDED.updated_at
     RETURNING *`,
    kind, JSON.stringify(payload), dedupeKey ?? null, timestamp,
  );
  return { ...row, payload: jsonValue(row.payload, {}) };
}

export async function claimNextJob(): Promise<DiscoveryJob | null> {
  return withTransaction(async () => {
    const token = randomUUID();
    const row = await getDb().one(
      `UPDATE ry_discovery_jobs SET status='running',attempts=attempts+1,lease_until=$1,lease_token=$3,updated_at=$1
       WHERE id=(
         SELECT id FROM ry_discovery_jobs
         WHERE (status='queued' OR (status='running' AND lease_until<$2)) AND next_run_at<=$2 AND (lease_until IS NULL OR lease_until<$2)
         ORDER BY next_run_at ASC,id ASC FOR UPDATE SKIP LOCKED LIMIT 1
       ) RETURNING *`,
      new Date(Date.now() + 5 * 60_000).toISOString(), now(), token,
    );
    return row ? { ...row, payload: jsonValue(row.payload, {}) } : null;
  });
}

export async function completeJob(id: number, error = "", leaseToken = ""): Promise<void> {
  const timestamp = now();
  if (error) {
    await getDb().execute(
      `UPDATE ry_discovery_jobs SET status='failed',last_error=$1,next_run_at=$2,lease_until=NULL,lease_token='',updated_at=$3
       WHERE id=$4 AND lease_token=$5`,
      error, new Date(Date.now() + 60_000).toISOString(), timestamp, id, leaseToken,
    );
  } else {
    await getDb().execute(
      "UPDATE ry_discovery_jobs SET status='completed',last_error='',lease_until=NULL,lease_token='',updated_at=$1 WHERE id=$2 AND lease_token=$3",
      timestamp, id, leaseToken,
    );
  }
}

export async function deferJob(id: number, nextRunAt: string, error = "", leaseToken = ""): Promise<void> {
  await getDb().execute(
    "UPDATE ry_discovery_jobs SET status='queued',last_error=$1,next_run_at=$2,lease_until=NULL,lease_token='',updated_at=$3 WHERE id=$4 AND lease_token=$5",
    error, nextRunAt, now(), id, leaseToken,
  );
}

export async function getJob(id: number): Promise<DiscoveryJob | null> {
  const row = await getDb().one("SELECT * FROM ry_discovery_jobs WHERE id=$1", id);
  return row ? { ...row, payload: jsonValue(row.payload, {}) } : null;
}

export async function listPlans(): Promise<DiscoveryPlan[]> {
  const rows = await getDb().many("SELECT * FROM ry_discovery_plans ORDER BY id DESC");
  return rows.map((row) => ({ ...row, items: jsonValue(row.items, []) }));
}

export async function savePlan(input: DiscoveryPlan): Promise<DiscoveryPlan> {
  const timestamp = now();
  const row = input.id
    ? await getDb().one(
      `UPDATE ry_discovery_plans SET title=$1,brief=$2,lang=$3,status=$4,target_date=$5,items=$6::jsonb,updated_at=$7 WHERE id=$8 RETURNING *`,
      input.title, input.brief, input.lang, input.status, input.target_date ?? null, JSON.stringify(input.items), timestamp, input.id,
    )
    : await getDb().one(
      `INSERT INTO ry_discovery_plans (title,brief,lang,status,target_date,items,created_by,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$8) RETURNING *`,
      input.title, input.brief, input.lang, input.status, input.target_date ?? null,
      JSON.stringify(input.items), input.created_by ?? null, timestamp,
    );
  return { ...row, items: jsonValue(row.items, []) };
}

export async function deletePlan(id: number): Promise<void> {
  await getDb().execute("DELETE FROM ry_discovery_plans WHERE id=$1", id);
}

export async function listConnections(): Promise<DiscoveryConnection[]> {
  const rows = await getDb().many("SELECT * FROM ry_discovery_connections ORDER BY id DESC");
  return rows.map((row) => {
    const { api_key, ...publicRow } = row;
    return {
      ...publicRow,
      headers: jsonValue(row.headers, {}),
      config: jsonValue(row.config, {}),
      enabled: Boolean(Number(row.enabled)),
      has_key: Boolean(api_key),
    };
  });
}

export async function saveConnection(input: DiscoveryConnection): Promise<DiscoveryConnection> {
  const timestamp = now();
  const previous = input.id ? await getDb().one("SELECT api_key FROM ry_discovery_connections WHERE id=$1", input.id) : null;
  const key = input.api_key === "" && previous ? previous.api_key : (input.api_key ?? "");
  const row = input.id
    ? await getDb().one(
      `UPDATE ry_discovery_connections SET name=$1,kind=$2,base_url=$3,api_key=$4,headers=$5::jsonb,config=$6::jsonb,enabled=$7,updated_at=$8 WHERE id=$9 RETURNING *`,
      input.name, input.kind, input.base_url, key, JSON.stringify(input.headers), JSON.stringify(input.config), input.enabled ? 1 : 0, timestamp, input.id,
    )
    : await getDb().one(
      `INSERT INTO ry_discovery_connections (name,kind,base_url,api_key,headers,config,enabled,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$8) RETURNING *`,
      input.name, input.kind, input.base_url, key, JSON.stringify(input.headers), JSON.stringify(input.config), input.enabled ? 1 : 0, timestamp,
    );
  const { api_key, ...publicRow } = row;
  return { ...publicRow, headers: jsonValue(row.headers, {}), config: jsonValue(row.config, {}), enabled: Boolean(Number(row.enabled)), has_key: Boolean(api_key) };
}

export async function deleteConnection(id: number): Promise<void> {
  await getDb().execute("DELETE FROM ry_discovery_connections WHERE id=$1", id);
}
