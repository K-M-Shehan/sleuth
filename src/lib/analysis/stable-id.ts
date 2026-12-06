import { createHash } from "node:crypto";

import type { ModuleId } from "./schema";

export function compareStableText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function stableToken(...parts: readonly string[]): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(String(Buffer.byteLength(part, "utf8")));
    hash.update(":");
    hash.update(part);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 32);
}

export function evidenceId(module: ModuleId, ...parts: readonly string[]) {
  return `evidence:${module}:${stableToken(...parts)}`;
}

export function findingId(module: ModuleId, ...parts: readonly string[]) {
  return `finding:${module}:${stableToken(...parts)}`;
}

export function excerpt(value: string, maximum = 500): string {
  const compact = value.trim().replace(/\s+/g, " ");
  return compact.length <= maximum
    ? compact
    : `${compact.slice(0, maximum - 3)}...`;
}
