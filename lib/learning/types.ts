export const LEARNING_COURSE_STATUSES = ["draft", "pending", "published", "archived"] as const;
export const LEARNING_VISIBILITIES = ["public", "registered", "private"] as const;
export const LEARNING_LEVELS = ["beginner", "intermediate", "advanced", "all"] as const;
export const LEARNING_ITEM_TYPES = ["lesson", "quiz", "assignment"] as const;
export const LEARNING_QUESTION_TYPES = ["single", "multiple", "true_false", "short_answer", "fill_blank", "matching", "ordering", "essay"] as const;
export const LEARNING_DRIP_TYPES = ["none", "unlock_by_date", "specific_days", "unlock_sequentially", "after_prerequisite"] as const;
export const LEARNING_ENROLLMENT_STATUSES = ["active", "pending", "expired", "cancelled", "completed"] as const;
export const LEARNING_SUBMISSION_STATUSES = ["submitted", "graded", "needs_revision"] as const;
export const LEARNING_NOTIFICATION_CHANNELS = ["email", "onsite", "sms"] as const;

export type LearningCourseStatus = (typeof LEARNING_COURSE_STATUSES)[number];
export type LearningVisibility = (typeof LEARNING_VISIBILITIES)[number];
export type LearningLevel = (typeof LEARNING_LEVELS)[number];
export type LearningItemType = (typeof LEARNING_ITEM_TYPES)[number];
export type LearningQuestionType = (typeof LEARNING_QUESTION_TYPES)[number];
export type LearningDripType = (typeof LEARNING_DRIP_TYPES)[number];

export class LearningValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LearningValidationError";
  }
}

function oneOf<T extends readonly string[]>(value: unknown, allowed: T, label: string, fallback?: T[number]): T[number] {
  if (value === undefined || value === null || value === "") {
    if (fallback !== undefined) return fallback;
    throw new LearningValidationError(`${label} is required.`);
  }
  if (!allowed.includes(String(value) as T[number])) throw new LearningValidationError(`Invalid ${label}.`);
  return String(value) as T[number];
}

export function validateLearningId(value: unknown, label = "ID"): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new LearningValidationError(`A valid ${label} is required.`);
  return id;
}

export function optionalLearningId(value: unknown, label = "ID"): number | null {
  if (value === undefined || value === null || value === "") return null;
  return validateLearningId(value, label);
}

export function validateSlug(value: unknown, label = "Slug"): string {
  if (typeof value !== "string") throw new LearningValidationError(`${label} is required.`);
  const slug = value.trim().toLowerCase();
  if (!slug) throw new LearningValidationError(`${label} is required.`);
  if (slug.length > 200) throw new LearningValidationError(`${label} is too long.`);
  if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/u.test(slug)) throw new LearningValidationError(`${label} may contain letters, numbers, hyphens and underscores.`);
  return slug;
}

export function validateText(value: unknown, label: string, max: number, required = true): string {
  if (typeof value !== "string") {
    if (!required && (value === undefined || value === null)) return "";
    throw new LearningValidationError(`${label} is required.`);
  }
  const text = value.trim();
  if (required && !text) throw new LearningValidationError(`${label} is required.`);
  if (text.length > max) throw new LearningValidationError(`${label} must be ${max} characters or fewer.`);
  return text;
}

export function validateNumber(value: unknown, label: string, min: number, max: number, fallback?: number): number {
  if (value === undefined || value === null || value === "") {
    if (fallback !== undefined) return fallback;
    throw new LearningValidationError(`${label} is required.`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new LearningValidationError(`${label} must be between ${min} and ${max}.`);
  return n;
}

export function validateStatus(value: unknown): LearningCourseStatus {
  return oneOf(value, LEARNING_COURSE_STATUSES, "Status", "draft");
}
export function validateVisibility(value: unknown): LearningVisibility {
  return oneOf(value, LEARNING_VISIBILITIES, "Visibility", "public");
}
export function validateLevel(value: unknown): LearningLevel {
  return oneOf(value, LEARNING_LEVELS, "Level", "beginner");
}
export function validateItemType(value: unknown): LearningItemType {
  return oneOf(value, LEARNING_ITEM_TYPES, "Item type");
}
export function validateQuestionType(value: unknown): LearningQuestionType {
  return oneOf(value, LEARNING_QUESTION_TYPES, "Question type", "single");
}
export function validateDripType(value: unknown): LearningDripType {
  return oneOf(value, LEARNING_DRIP_TYPES, "Drip type", "none");
}
export function validateEnrollmentStatus(value: unknown) {
  return oneOf(value, LEARNING_ENROLLMENT_STATUSES, "Enrollment status", "active");
}
export function validateSubmissionStatus(value: unknown) {
  return oneOf(value, LEARNING_SUBMISSION_STATUSES, "Submission status", "submitted");
}

export function parseStringArray(value: unknown, label: string, max = 20): string[] {
  if (value === undefined || value === null || value === "") return [];
  let input: unknown[];
  if (Array.isArray(value)) input = value;
  else if (typeof value === "string") {
    try { input = JSON.parse(value); } catch { input = value.split(","); }
  } else throw new LearningValidationError(`${label} must be a list.`);
  if (!Array.isArray(input) || input.length > max) throw new LearningValidationError(`${label} must be a list with at most ${max} entries.`);
  return input.map((item) => validateText(item, label, 500, false)).filter(Boolean);
}

export function parseJsonObject(value: unknown, label: string): Record<string, unknown> {
  if (value === undefined || value === null || value === "") return {};
  let parsed: unknown = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value); } catch { throw new LearningValidationError(`${label} must be valid JSON.`); }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new LearningValidationError(`${label} must be an object.`);
  return parsed as Record<string, unknown>;
}

export interface LearningSettings {
  enabled: boolean;
  coursesPerPage: number;
  lessonsPerPage: number;
  instructorCanPublish: boolean;
  instructorCanChangeAuthor: boolean;
  guestCheckout: boolean;
  enableReviews: boolean;
  enableQuestions: boolean;
  enableWishlist: boolean;
  enableCertificates: boolean;
  enableSubscriptions: boolean;
  enableBundles: boolean;
  enableContentBank: boolean;
  enableNotifications: boolean;
  enableEmailQueue: boolean;
  enableAnalytics: boolean;
  enableGradebook: boolean;
  enablePrerequisites: boolean;
  enableMultiInstructor: boolean;
  enableGiftCourses: boolean;
  completionVideoPercent: number;
  coursePreview: boolean;
  comingSoon: boolean;
  hideAdminBar: boolean;
  emailFromAddress: string;
}

export const LEARNING_SETTINGS_DEFAULTS: LearningSettings = {
  enabled: true,
  coursesPerPage: 12,
  lessonsPerPage: 20,
  instructorCanPublish: false,
  instructorCanChangeAuthor: false,
  guestCheckout: false,
  enableReviews: true,
  enableQuestions: true,
  enableWishlist: true,
  enableCertificates: true,
  enableSubscriptions: true,
  enableBundles: true,
  enableContentBank: true,
  enableNotifications: true,
  enableEmailQueue: true,
  enableAnalytics: true,
  enableGradebook: true,
  enablePrerequisites: true,
  enableMultiInstructor: true,
  enableGiftCourses: true,
  completionVideoPercent: 90,
  coursePreview: true,
  comingSoon: true,
  hideAdminBar: false,
  emailFromAddress: "",
};
