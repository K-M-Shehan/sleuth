import { Suspense } from "react";

import AnalysisReport from "./report";

export default function AnalysisPage({
  params,
}: PageProps<"/analyses/[analysisId]">) {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[#f5f2eb] text-sm text-[#667066]">
          Opening the Sleuth field report…
        </main>
      }
    >
      <ResolvedAnalysis params={params} />
    </Suspense>
  );
}

async function ResolvedAnalysis({
  params,
}: {
  params: PageProps<"/analyses/[analysisId]">["params"];
}) {
  const { analysisId } = await params;
  return <AnalysisReport analysisId={analysisId} />;
}
