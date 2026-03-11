#!/usr/bin/env node

const baseUrl = (process.env.ENV_DOCTOR_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const probeFlag = process.env.ENV_DOCTOR_PROBE || "1";
const url = `${baseUrl}/api/env/doctor?probe=${encodeURIComponent(probeFlag)}`;

function printBanner(message) {
    process.stdout.write(`${message}\n`);
}

try {
    printBanner(`[env:doctor] checking ${url}`);

    const response = await fetch(url);
    const raw = await response.text();

    let payload;
    try {
        payload = JSON.parse(raw);
    } catch {
        payload = null;
    }

    printBanner(`[env:doctor] HTTP ${response.status}`);
    if (payload) {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
        process.stdout.write(`${raw}\n`);
    }

    if (!response.ok) {
        process.exit(1);
    }

    if (payload?.status === "down") {
        process.exit(1);
    }
} catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[env:doctor] failed: ${detail}\n`);
    process.stderr.write("[env:doctor] ensure the app is running and reachable at ENV_DOCTOR_BASE_URL.\n");
    process.exit(1);
}
