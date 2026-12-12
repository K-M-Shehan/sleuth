import { listRecords, lookupRecord } from "../catalog/registry";
import { normalizeRecord } from "../catalog/normalize";

export function createServerRoutes(
  loadRecords: () => { id: string; title: string; cabinet: string }[],
) {
  return {
    list: () => listRecords().map(normalizeRecord),
    find: (id: string) => lookupRecord(id),
    load: () => loadRecords(),
  };
}
