import { NextResponse } from "next/server";

function isTruthy(value: string | undefined): boolean {
    if (!value) return false;
    const normalized = value.trim().toLowerCase();
    return normalized === "1"
        || normalized === "true"
        || normalized === "yes"
        || normalized === "on";
}

export function authorizeCronRequest(request: Request): NextResponse | null {
    const allowUnauthInDev = process.env.NODE_ENV !== "production"
        && isTruthy(process.env.ALLOW_UNAUTH_CRON_IN_DEV);

    if (allowUnauthInDev) {
        return null;
    }

    const cronSecret = process.env.CRON_SECRET?.trim();
    if (!cronSecret) {
        return NextResponse.json(
            {
                success: false,
                code: "CRON_SECRET_NOT_CONFIGURED",
                message: "set CRON_SECRET env",
            },
            { status: 503 }
        );
    }

    const authHeader = request.headers.get("authorization") ?? "";
    if (authHeader !== `Bearer ${cronSecret}`) {
        return NextResponse.json(
            {
                success: false,
                code: "CRON_SECRET_INVALID",
                message: "invalid cron secret",
            },
            { status: 403 }
        );
    }

    return null;
}
