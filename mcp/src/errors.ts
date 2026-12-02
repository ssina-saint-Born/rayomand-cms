export type ToolErrorCode =
    | "SCOPE_REQUIRED"
    | "CONFIRM_REQUIRED"
    | "RATE_LIMITED"
    | "NOT_CONFIGURED"
    | "INVALID_ARGUMENTS"
    | "CMS_ERROR";

/** Structured failure so an agent can react instead of retrying blindly. */
export class ToolError extends Error {
    readonly code: ToolErrorCode;
    readonly status: number;
    readonly details?: unknown;
    constructor(code: ToolErrorCode, status: number, message: string, details?: unknown) {
        super(message);
        this.name = "ToolError";
        this.code = code;
        this.status = status;
        this.details = details;
    }

    toJSON() {
        return { error: this.code, message: this.message, status: this.status, details: this.details };
    }
}

export function cmsError(status: number, message: string, payload?: unknown): ToolError {
    return new ToolError("CMS_ERROR", status, message, payload);
}