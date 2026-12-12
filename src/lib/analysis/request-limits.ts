export const MAX_CONCURRENT_ANALYSIS_REQUESTS = 4;

let activeRequests = 0;

export function tryAcquireAnalysisSlot(): boolean {
  if (activeRequests >= MAX_CONCURRENT_ANALYSIS_REQUESTS) {
    return false;
  }
  activeRequests += 1;
  return true;
}

export function releaseAnalysisSlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
}

export function resetAnalysisSlots(): void {
  activeRequests = 0;
}

export function getActiveAnalysisRequestCount(): number {
  return activeRequests;
}
