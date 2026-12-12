import { getStoredReport } from "../../../../lib/analysis/report-store";

export async function GET(
  _request: Request,
  context: { params: Promise<{ reportId: string }> },
) {
  const { reportId } = await context.params;
  const report = getStoredReport(reportId);
  if (report === undefined) {
    return Response.json(
      { error: { code: "REPORT_NOT_FOUND", message: "Report unavailable." } },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  return Response.json(report, {
    headers: { "Cache-Control": "no-store" },
  });
}
