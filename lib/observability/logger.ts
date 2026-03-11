import { ApiErrorCode } from "@/lib/observability/errors";

type LogLevel = "info" | "warn" | "error" | "debug";

export interface LogContext {
    requestId?: string;
    userId?: string;
    path?: string;
    method?: string;
    durationMs?: number;
    errorCode?: ApiErrorCode | string;
    [key: string]: unknown;
}

class Logger {
    private formatMessage(level: LogLevel, message: string, context: LogContext) {
        return JSON.stringify({
            timestamp: new Date().toISOString(),
            level,
            message,
            ...context,
        });
    }

    info(message: string, context: LogContext = {}) {
        console.log(this.formatMessage("info", message, context));
    }

    warn(message: string, context: LogContext = {}) {
        console.warn(this.formatMessage("warn", message, context));
    }

    error(message: string, error?: Error | unknown, context: LogContext = {}) {
        const errorDetails = error instanceof Error
            ? {
                errorName: error.name,
                errorMessage: error.message,
                stack: error.stack,
            }
            : { rawError: error };

        console.error(this.formatMessage("error", message, { ...context, ...errorDetails }));
    }

    debug(message: string, context: LogContext = {}) {
        if (process.env.NODE_ENV !== "production") {
            console.debug(this.formatMessage("debug", message, context));
        }
    }

    metric(name: string, value: number, tags: Record<string, string | number> = {}) {
        console.log(JSON.stringify({
            type: "metric",
            timestamp: new Date().toISOString(),
            name,
            value,
            tags,
        }));
    }
}

export const logger = new Logger();
