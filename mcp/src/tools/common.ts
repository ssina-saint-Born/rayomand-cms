import { z } from "zod";
import { confirmField, dryRunField } from "../toolkit.js";

export const idField = z.number().int().positive().describe("Numeric id of the record.");
export const limitField = z.number().int().min(1).max(200).optional().describe("How many rows to return (max 200).");
export const offsetField = z.number().int().min(0).optional().describe("Pagination offset.");
export const searchField = z.string().optional().describe("Free-text search, if the endpoint supports it.");
export const queryField = z.record(z.union([z.string(), z.number(), z.boolean()])).optional().describe("Extra query-string parameters forwarded to the CMS.");
export const bodyField = z.record(z.any()).optional().describe("Extra JSON fields merged into the request body.");

export const confirm = confirmField;
export const dryRun = dryRunField;

export function withBody(base: Record<string, unknown>, extra: Record<string, any> | undefined): Record<string, unknown> {
    return extra ? { ...base, ...extra } : base;
}

export function withQuery(base: Record<string, unknown>, extra: Record<string, unknown> | undefined): Record<string, unknown> {
    return extra ? { ...base, ...extra } : base;
}