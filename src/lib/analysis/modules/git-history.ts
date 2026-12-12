import type { AnalysisModule } from "../module-contract";
import { moduleDiagnostic } from "../module-contract";
import { moduleContribution } from "../evidence";

export const gitHistoryModule: AnalysisModule<null> = {
  id: "git-history",
  emptyData: null,
  run({ snapshot }) {
    const message =
      snapshot.gitMetadata.availability === "available"
        ? "Git metadata was detected in the archive but is not retained for historical analysis."
        : snapshot.gitMetadata.availability === "absent"
          ? "No Git metadata was included in the repository archive."
          : snapshot.gitMetadata.availability === "invalid"
            ? `Git metadata is invalid and cannot be analyzed: ${snapshot.gitMetadata.reason ?? "no reason provided"}.`
            : "Git metadata was not inspected by the archive processor.";

    return {
      contribution: moduleContribution(
        "git-history",
        [],
        [],
        [
          moduleDiagnostic(
            "git-history",
            "git-history-not-retained",
            "info",
            `${message} Historical commits, contributors, and file activity are not inferred.`,
          ),
        ],
        "skipped",
      ),
      data: null,
    };
  },
};
