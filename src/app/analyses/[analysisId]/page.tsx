import { Suspense } from "react";

import AnalysisReport from "./report";

export default function AnalysisPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[#f5f2eb] text-sm text-[#667066]">
          Opening the field report…
        </main>
      }
    >
      <AnalysisReport />
    </Suspense>
  );
}
