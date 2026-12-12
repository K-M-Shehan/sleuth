import express from "express";

import { loadFieldRecords } from "../ingest/record-loader";
import { createServerRoutes } from "./routes";
import { openLegacyArchive } from "./readers/legacy-archive-reader";

export function createArchiveServer() {
  const app = express();
  app.use("/records", createServerRoutes(loadFieldRecords));
  app.locals.legacyArchive = openLegacyArchive;
  return app;
}
