import { execSync, spawn } from "child_process";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { redis } from "./lib/redis";

const prisma = new PrismaClient();
const PORT = 3002;
const BASE_URL = `http://localhost:${PORT}`;

interface RuntimeReport {
    failedEndpoints: string[];
    incorrectResponses: string[];
    missingErrorHandling: string[];
}

interface SearchLikeResult {
    sourceProvider?: string;
}

interface SearchLikeItem {
    id?: string;
    variants?: SearchLikeResult[];
}

interface SearchLikeResponse {
    success?: boolean;
    errorCode?: string;
    results?: SearchLikeItem[];
}

async function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer() {
    console.log("Waiting for server to start...");
    for (let i = 0; i < 20; i++) {
        try {
            const res = await fetch(`${BASE_URL}/api/health`);
            if (res.ok) return;
        } catch {
            // ignore
        }
        await sleep(1000);
    }
    throw new Error("Server failed to start");
}

async function runTests() {
    const report: RuntimeReport = {
        failedEndpoints: [],
        incorrectResponses: [],
        missingErrorHandling: [],
    };

    const server = spawn("npm", ["start", "--", "-p", PORT.toString()], {
        stdio: "ignore",
        env: { ...process.env, PORT: PORT.toString() },
    });

    try {
        await waitForServer();

        console.log("=== Testing Public Endpoints ===");

        let res = await fetch(`${BASE_URL}/api/health`);
        let data = await res.json() as { status?: string; services?: { redis?: { status?: string } } };
        if (data.status !== "ok") report.failedEndpoints.push("GET /api/health");
        else console.log("GET /api/health passed");

        res = await fetch(`${BASE_URL}/api/search?q=artist%20alpha&homeMarket=RU&compareMarkets=US,GB,DE`);
        let searchData = await res.json() as SearchLikeResponse;
        if (!searchData.success || !searchData.results) report.failedEndpoints.push("GET /api/search");
        else console.log("GET /api/search passed");

        res = await fetch(`${BASE_URL}/api/discovery/new`);
        searchData = await res.json() as SearchLikeResponse;
        if (!searchData.success) report.failedEndpoints.push("GET /api/discovery/new");
        else console.log("GET /api/discovery/new passed");

        res = await fetch(`${BASE_URL}/api/discovery/hot`);
        searchData = await res.json() as SearchLikeResponse;
        if (!searchData.success) report.failedEndpoints.push("GET /api/discovery/hot");
        else console.log("GET /api/discovery/hot passed");

        res = await fetch(`${BASE_URL}/api/discovery/charts`);
        searchData = await res.json() as SearchLikeResponse;
        if (!searchData.success) report.failedEndpoints.push("GET /api/discovery/charts");
        else console.log("GET /api/discovery/charts passed");

        console.log("=== Testing Authenticated Endpoints ===");

        const testEmail = "test@example.com";
        const testPassword = "password123";
        const hashedPassword = await bcrypt.hash(testPassword, 12);

        await prisma.user.upsert({
            where: { email: testEmail },
            update: { password: hashedPassword },
            create: { name: "Test User", email: testEmail, password: hashedPassword },
        });

        const csrfRes = await fetch(`${BASE_URL}/api/auth/csrf`);
        const csrfData = await csrfRes.json() as { csrfToken: string };
        const csrfCookie = csrfRes.headers.getSetCookie()?.map((cookie) => cookie.split(";")[0]).join("; ") || "";

        const loginRes = await fetch(`${BASE_URL}/api/auth/callback/credentials`, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                Cookie: csrfCookie,
            },
            body: new URLSearchParams({
                csrfToken: csrfData.csrfToken,
                email: testEmail,
                password: testPassword,
                json: "true",
            }),
        });

        const authCookies = loginRes.headers.getSetCookie();
        if (!authCookies || authCookies.length === 0) throw new Error("Failed to get auth cookies");
        const cookieHeader = authCookies.map((cookie) => cookie.split(";")[0]).join("; ");

        const searchRes = await fetch(`${BASE_URL}/api/search?q=bad&homeMarket=RU&compareMarkets=US,GB,DE`);
        searchData = await searchRes.json() as SearchLikeResponse;
        const releaseId = searchData.results?.[0]?.id || "non-existent-id";

        res = await fetch(`${BASE_URL}/api/likes`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: cookieHeader },
            body: JSON.stringify({ releaseItemId: releaseId }),
        });
        if (res.status !== 200 && res.status !== 201) {
            report.failedEndpoints.push("POST /api/likes");
        } else {
            console.log("POST /api/likes passed");
        }

        res = await fetch(`${BASE_URL}/api/playlists`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: cookieHeader },
            body: JSON.stringify({ name: "My Runtime Playlist" }),
        });

        const playlistResponse = await res.json().catch(() => ({})) as { playlist?: { id?: string } };
        const playlistId = playlistResponse.playlist?.id;
        if (!playlistId) {
            report.failedEndpoints.push("POST /api/playlists");
        } else {
            console.log("POST /api/playlists passed");
        }

        if (playlistId) {
            res = await fetch(`${BASE_URL}/api/playlists/${playlistId}/tracks`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: cookieHeader },
                body: JSON.stringify({ releaseItemId: releaseId }),
            });
            if (!res.ok) report.failedEndpoints.push("POST /api/playlists/{id}/tracks");
            else console.log("POST /api/playlists/{id}/tracks passed");
        }

        console.log("=== Simulating Infrastructure Failures ===");

        const todayStr = new Date().toISOString().split("T")[0];
        await redis.set(`youtube_quota_usage_today_${todayStr}`, 100000);

        res = await fetch(`${BASE_URL}/api/search?q=quota_test&homeMarket=RU&compareMarkets=US,GB,DE`);
        searchData = await res.json() as SearchLikeResponse;
        if (!searchData.success) {
            report.incorrectResponses.push("YouTube quota exceeded caused API crash rather than degradation");
        } else {
            const hasYouTube = (searchData.results ?? []).some((result) =>
                (result.variants ?? []).some((variant) => variant.sourceProvider === "youtube")
            );
            if (hasYouTube) report.incorrectResponses.push("YouTube results returned despite quota exceed");
            else console.log("YouTube quota degradation passed safely");
        }

        console.log("Shutting down Redis Docker container...");
        execSync("docker compose stop redis");

        res = await fetch(`${BASE_URL}/api/health`);
        data = await res.json() as { services?: { redis?: { status?: string } } };
        if (res.status !== 503 || data.services?.redis?.status !== "down") {
            report.missingErrorHandling.push("Health route didn't properly catch Redis down status");
        } else {
            console.log("Redis downtime correctly caught by health route");
        }

        res = await fetch(`${BASE_URL}/api/search?q=redis_down_test&homeMarket=RU&compareMarkets=US,GB,DE`);
        searchData = await res.json() as SearchLikeResponse;
        if (searchData.errorCode !== "INTERNAL_ERROR" && searchData.errorCode !== "RATE_LIMITED") {
            console.log("Warning: API reaction to Redis down", searchData);
        } else {
            console.log("Redis downtime handled safely by search pipeline");
        }

        execSync("docker compose start redis");
        await sleep(2000);
    } finally {
        console.log("Cleaning up server...");
        server.kill();
        await prisma.$disconnect();
    }

    console.log("\n=== Final Report ===");
    console.log(JSON.stringify(report, null, 2));
}

runTests().catch((error) => {
    console.error(error);
    process.exit(1);
});
