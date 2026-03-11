import { NextResponse } from "next/server";
import { buildRuntimeDoctorReport } from "@/lib/diagnostics/runtimeDoctor";

export const dynamic = "force-dynamic";

export async function GET() {
    const report = await buildRuntimeDoctorReport({ probeProviders: false });
    const httpStatus = report.status === "down" ? 503 : 200;
    return NextResponse.json(report, { status: httpStatus });
}
