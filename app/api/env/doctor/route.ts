import { NextResponse } from "next/server";
import { buildRuntimeDoctorReport } from "@/lib/diagnostics/runtimeDoctor";

export const dynamic = "force-dynamic";

function parseProbeFlag(raw: string | null): boolean {
    if (!raw) return true;
    const normalized = raw.trim().toLowerCase();
    return normalized !== "0" && normalized !== "false" && normalized !== "off";
}

export async function GET(req: Request) {
    const { searchParams } = new URL(req.url);
    const probeProviders = parseProbeFlag(searchParams.get("probe"));

    const report = await buildRuntimeDoctorReport({ probeProviders });
    const httpStatus = report.status === "down" ? 503 : 200;

    return NextResponse.json(report, { status: httpStatus });
}
