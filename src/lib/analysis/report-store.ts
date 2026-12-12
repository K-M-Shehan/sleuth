import { randomUUID } from "node:crypto";

import type { AnalysisResult } from "./schema";

export const REPORT_STORE_LIMITS = {
  maxReports: 20,
  ttlMs: 30 * 60 * 1000,
} as const;

interface StoredReport {
  result: AnalysisResult;
  expiresAt: number;
}

const reports = new Map<string, StoredReport>();

export function reportIdentifierPattern(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

export function removeExpiredReports(now = Date.now()): number {
  let removed = 0;
  for (const [id, report] of reports) {
    if (report.expiresAt <= now) {
      reports.delete(id);
      removed += 1;
    }
  }
  return removed;
}

export function createStoredReport(
  result: AnalysisResult,
  now = Date.now(),
): string {
  removeExpiredReports(now);
  while (reports.size >= REPORT_STORE_LIMITS.maxReports) {
    const oldest = reports.entries().next().value as
      [string, StoredReport] | undefined;
    if (oldest === undefined) break;
    reports.delete(oldest[0]);
  }
  const id = randomUUID();
  reports.set(id, {
    result,
    expiresAt: now + REPORT_STORE_LIMITS.ttlMs,
  });
  return id;
}

export function getStoredReport(
  id: string,
  now = Date.now(),
): AnalysisResult | undefined {
  if (!reportIdentifierPattern(id)) return undefined;
  removeExpiredReports(now);
  return reports.get(id)?.result;
}

export function clearStoredReports(): void {
  reports.clear();
}

export function getStoredReportCount(now = Date.now()): number {
  removeExpiredReports(now);
  return reports.size;
}
