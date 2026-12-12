import { normalizeRecord } from "./normalize";

export const CATALOG_SCHEMA_REVISION = 3;

export interface FieldRecord {
  id: string;
  title: string;
  cabinet: string;
}

const records: FieldRecord[] = [
  {
    id: "north-17",
    title: "Rain gauge, north boundary",
    cabinet: "A-04",
  },
  {
    id: "west-03",
    title: "Ferry landing sketch",
    cabinet: "B-12",
  },
];

export function listRecords(): FieldRecord[] {
  return records.map(normalizeRecord);
}

export function lookupRecord(id: string): FieldRecord | undefined {
  return listRecords().find((record) => record.id === id);
}

export function registryRevision(): number {
  return CATALOG_SCHEMA_REVISION;
}
