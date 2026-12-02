import { claimNextJob, completeJob, deferJob } from "./store";
import { DiscoveryIndexNowError, submitIndexNowUrls } from "./indexnow";
import type { DiscoveryJob } from "./types";

export interface DiscoveryWorkerResult {
  claimed: number;
  completed: number;
  deferred: number;
  failed: number;
  job_ids: number[];
}

function safeJobError(error: unknown): string {
  if (error instanceof DiscoveryIndexNowError) return error.message;
  return "Discovery job failed.";
}

async function runJob(job: DiscoveryJob): Promise<"completed" | "deferred" | "failed"> {
  try {
    if (job.kind !== "discovery.indexnow") throw new DiscoveryIndexNowError("Unsupported Discovery job kind.", 400);
    const urls = job.payload?.urls;
    if (!Array.isArray(urls) || !urls.length || urls.some((url) => typeof url !== "string"))
      throw new DiscoveryIndexNowError("The Discovery IndexNow job has no valid URLs.", 400);
    const result = await submitIndexNowUrls(urls);
    if (result.throttled) {
      const message = `IndexNow is throttled; retry in ${result.retry_after_seconds} seconds.`;
      if (job.attempts >= job.max_attempts) {
        await completeJob(job.id, message, job.lease_token);
        return "failed";
      }
      await deferJob(job.id, new Date(Date.now() + result.retry_after_seconds * 1000).toISOString(), message, job.lease_token);
      return "deferred";
    }
    if (result.submission?.status === "failed") {
      const message = result.submission.error || "IndexNow submission failed.";
      console.error("[Discovery Search Intelligence] IndexNow submission failed", { job_id: job.id, error: message });
      if (job.attempts < job.max_attempts) {
        await deferJob(job.id, new Date(Date.now() + 120_000).toISOString(), message, job.lease_token);
        return "deferred";
      }
      await completeJob(job.id, message, job.lease_token);
      return "failed";
    }
    await completeJob(job.id, "", job.lease_token);
    return "completed";
  } catch (error) {
    const message = safeJobError(error);
    console.error("[Discovery Search Intelligence] job failed", { job_id: job.id, kind: job.kind, error: message });
    if (job.attempts < job.max_attempts) {
      const delay = Math.min(300, 60 * Math.max(1, job.attempts)) * 1000;
      await deferJob(job.id, new Date(Date.now() + delay).toISOString(), message, job.lease_token);
      return "deferred";
    }
    await completeJob(job.id, message, job.lease_token);
    return "failed";
  }
}

export async function runDiscoveryJobs(limit = 5): Promise<DiscoveryWorkerResult> {
  const result: DiscoveryWorkerResult = { claimed: 0, completed: 0, deferred: 0, failed: 0, job_ids: [] };
  const count = Math.max(1, Math.min(20, Math.floor(limit) || 5));
  for (let index = 0; index < count; index++) {
    const job = await claimNextJob();
    if (!job) break;
    result.claimed++;
    result.job_ids.push(job.id);
    const status = await runJob(job);
    result[status]++;
  }
  return result;
}
