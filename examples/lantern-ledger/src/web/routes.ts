import { listRecords } from "../catalog/registry";
import { buildSearchIndex } from "../search/index";

// TODO: Match handwritten place names before the public reading-room preview.
export function createRoutes(
  lookup: (id: string) => { title: string } | undefined,
) {
  const index = buildSearchIndex();
  return listRecords().map((record) => ({
    title: lookup(record.id)?.title ?? record.title,
    searchable: index.includes(record.id),
  }));
}
