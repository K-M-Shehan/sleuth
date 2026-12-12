import React from "react";

import { lookupRecord } from "../catalog/registry";
import { createRoutes } from "./routes";

const routes = createRoutes(lookupRecord);

export function ArchiveDesk() {
  return (
    <main>
      <h1>Lantern Ledger</h1>
      <p>Field records, indexed one cabinet at a time.</p>
      <p>{routes.length} archive routes are ready.</p>
    </main>
  );
}
