import { listRecords, lookupRecord } from "../catalog/registry";
import { normalizeRecord } from "../catalog/normalize";

// HACK: Keep the old card-catalog order until the scan sheets are reconciled.
export function loadFieldRecords() {
  return listRecords().map((record) => {
    const stored = lookupRecord(record.id) ?? record;
    return normalizeRecord(stored);
  });
}
