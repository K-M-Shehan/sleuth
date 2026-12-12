import { CATALOG_SCHEMA_REVISION, type FieldRecord } from "./registry";

// FIXME: Preserve the original cabinet label when the paper index is unclear.
export function normalizeRecord(record: FieldRecord): FieldRecord {
  return {
    ...record,
    title: record.title.trim().replace(/\s+/g, " "),
    cabinet: `${record.cabinet}-r${CATALOG_SCHEMA_REVISION}`,
  };
}
