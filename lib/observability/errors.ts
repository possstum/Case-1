export enum ApiErrorCode {
    UPSTREAM_UNAVAILABLE = "UPSTREAM_UNAVAILABLE",
    QUOTA_EXCEEDED = "QUOTA_EXCEEDED",
    RATE_LIMITED = "RATE_LIMITED",
    VALIDATION_ERROR = "VALIDATION_ERROR",
    NOT_FOUND = "NOT_FOUND",
    UNAUTHORIZED = "UNAUTHORIZED",
    INTERNAL_ERROR = "INTERNAL_ERROR",
    STREAM_NOT_FOUND = "STREAM_NOT_FOUND",
    STREAM_EXPIRED = "STREAM_EXPIRED",
    RESOLVE_FAILED = "RESOLVE_FAILED",
}

export class AppError extends Error {
    public readonly code: ApiErrorCode;
    public readonly status: number;
    public readonly details?: unknown;

    constructor(code: ApiErrorCode, message: string, status: number = 500, details?: unknown) {
        super(message);
        this.name = "AppError";
        this.code = code;
        this.status = status;
        this.details = details;
    }
}
