import { expect, test, type Page } from "@playwright/test";

import { createZip } from "../fixtures/zip";

const projectZip = createZip([
  {
    name: "field-project/package.json",
    content: Buffer.from(
      JSON.stringify({
        name: "field-project",
        dependencies: { react: "^19.0.0" },
      }),
    ),
  },
  {
    name: "field-project/src/index.ts",
    content: Buffer.from(
      [
        'import { feature } from "./feature";',
        'import "react";',
        'import "./missing";',
        "// TODO: verify this old path",
        "export { feature };",
      ].join("\n"),
    ),
  },
  {
    name: "field-project/src/feature.ts",
    content: Buffer.from("export const feature = true;\n"),
  },
]);

const nonSourceZip = createZip([
  {
    name: "archive-notes/README.md",
    content: Buffer.from("# Notes only\n"),
  },
  {
    name: "archive-notes/image.png",
    content: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00]),
  },
]);

async function upload(page: Page, name: string, buffer: Uint8Array) {
  await page.getByTestId("archive-input").setInputFiles({
    name,
    mimeType: "application/zip",
    buffer: Buffer.from(buffer),
  });
  await page.getByRole("button", { name: "Start investigation" }).click();
  await expect(page.getByTestId("analysis-success")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByTestId("view-report").click();
}

test("renders evidence-backed report sections and supports graph selection", async ({
  page,
}) => {
  await page.goto("/");
  await upload(page, "field-project.zip", projectZip);

  await expect(
    page.getByRole("heading", { name: "What the archive contains" }),
  ).toBeVisible();
  await expect(page.getByTestId("metric-files")).toContainText("3");
  await expect(
    page.getByRole("heading", { name: "Trace the internal references" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Markers left in comments" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Technology and manifest signals" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "What the evidence supports" }),
  ).toBeVisible();
  await expect(page.getByTestId("finding-card")).toContainText("TODO marker");
  await expect(page.getByTestId("finding-card")).toContainText(
    "TODO: verify this old path",
  );
  await expect(page.getByText("package.json", { exact: true })).toBeVisible();

  const graph = page.getByTestId("dependency-graph");
  await graph.scrollIntoViewIfNeeded();
  await expect(
    graph.getByTestId("dependency-graph-node").first(),
  ).toBeVisible();
  await graph.getByTestId("dependency-graph-node").first().click();
  await expect(page.getByTestId("graph-selection")).toContainText("src/");
  await expect(page.getByTestId("graph-selection")).toContainText("In-degree");

  const evidenceLink = page
    .getByRole("link", { name: /Evidence · src\/index\.ts:4/ })
    .first();
  await expect(evidenceLink).toBeVisible();
  await evidenceLink.click();
  await expect(page).toHaveURL(/#evidence-/);

  await page.getByRole("link", { name: /Forgotten work/ }).click();
  await expect(page).toHaveURL(/#forgotten-work$/);
});

test("shows the empty graph state for repositories without supported source files", async ({
  page,
}) => {
  await page.goto("/");
  await upload(page, "archive-notes.zip", nonSourceZip);

  await expect(page.getByTestId("empty-dependency-graph")).toContainText(
    "No JavaScript or TypeScript modules were mapped",
  );
  await expect(
    page.getByText("No recognized dependency manifests"),
  ).toBeVisible();
});

test("handles unavailable reports and remains usable at a mobile viewport", async ({
  page,
}) => {
  await page.goto("/analyses/not-a-real-report");
  await expect(
    page.getByRole("heading", {
      name: "This field report is not in this session",
    }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Return to upload" }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await upload(page, "field-project.zip", projectZip);
  await expect(
    page.getByRole("heading", { name: "What the archive contains" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
