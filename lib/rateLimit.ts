import { RateLimiterMemory } from "rate-limiter-flexible";
import { NextResponse } from "next/server";

// Fallback to in-memory rate limiting since Redis is not required
const rateLimiter = new RateLimiterMemory({
    keyPrefix: "ratelimit_api",
    points: 10,       // Number of points
    duration: 10,     // Per second(s)
});

/**
 * Validates rate limit for a specific identifier (IP address or User ID).
 * Returns true if allowed, false if rate limited.
 */
export async function checkRateLimit(req: Request, identifier: string): Promise<boolean> {
    try {
        await rateLimiter.consume(identifier, 1);
        return true; // Allowed
    } catch {
        return false; // Rate limited
    }
}

/**
 * Helper to generate a standardized 429 Response.
 */
export function rateLimitResponse() {
    return NextResponse.json(
        {
            error: "Too Many Requests",
            message: "You have exceeded your request limit. Please try again later.",
            code: "RATE_LIMITED"
        },
        { status: 429, headers: { "Retry-After": "10" } }
    );
}

/**
 * Extracts a robust IP address identifier from the request headers
 */
export function getIpIdentifier(req: Request): string {
    // If behind a proxy like Cloudflare or Nginx:
    const forwardedFor = req.headers.get("x-forwarded-for");
    if (forwardedFor) {
        return forwardedFor.split(",")[0].trim();
    }

    // Vercel / Next.js standard headers
    const realIp = req.headers.get("x-real-ip");
    if (realIp) {
        return realIp;
    }

    // Fallback
    return "anonymous_ip";
}
