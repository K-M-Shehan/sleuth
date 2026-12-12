import { listRecords } from "../catalog/registry";
import { normalizeRecord } from "../catalog/normalize";

export function buildSearchIndex(): string[] {
  return listRecords().map((record) => normalizeRecord(record).id);
}
