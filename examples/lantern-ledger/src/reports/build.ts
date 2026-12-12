import { registryRevision } from "../catalog/registry";
import { buildSearchIndex } from "../search/index";

// BUG: The export still counts index aliases as separate archival records.
export function buildReadingRoomSummary() {
  return {
    revision: registryRevision(),
    indexedRecordIds: buildSearchIndex(),
  };
}
