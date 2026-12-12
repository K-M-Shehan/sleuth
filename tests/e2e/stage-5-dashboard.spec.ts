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

const largeGraphZip = createZip(
  Array.from({ length: 210 }, (_, index) => {
    const imports = [1, 2, 3].map((offset) => {
      const target = (index + offset) % 210;
      return `import "./module-${String(target).padStart(3, "0")}";`;
    });
    if (index < 60) imports.push(`import "external-${index}";`);
    return {
      name: `large-project/src/module-${String(index).padStart(3, "0")}.ts`,
      content: Buffer.from(`${imports.join("\n")}\n`),
    };
  }),
);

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
  await expect(graph.getByLabel("Dependency graph controls")).toBeVisible();
  await expect(
    graph.getByTestId("dependency-graph-file-node").first(),
  ).toBeVisible();
  await graph.getByTestId("dependency-graph-file-node").first().click();
  await expect(page.getByTestId("graph-selection")).toContainText("src/");
  await expect(page.getByTestId("graph-selection")).toContainText(
    "Full report degree",
  );
  await expect(page.getByText("Full report · modules")).toBeVisible();
  await expect(page.getByTestId("graph-render-summary")).toContainText(
    "2 of 2 file nodes",
  );
  await expect(page.getByTestId("graph-render-summary")).toContainText(
    "3 of 3 edges",
  );

  await graph.getByTestId("dependency-graph-reference-node").first().click();
  await expect(page.getByTestId("graph-selection")).toContainText(
    "Source · src/index.ts:",
  );

  const evidenceLink = page
    .getByRole("link", { name: /Evidence · src\/index\.ts:4/ })
    .first();
  await expect(evidenceLink).toBeVisible();
  await evidenceLink.click();
  await expect(page).toHaveURL(/#evidence-/);
  await expect(
    page.locator("details[id^='evidence-todo-'][open]"),
  ).toContainText("TODO: verify this old path");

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

  await upload(page, "field-project.zip", projectZip);
  const graph = page.getByTestId("dependency-graph");
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await graph.scrollIntoViewIfNeeded();
    await expect(graph.getByLabel("Dependency graph controls")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "What the archive contains" }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  }
});

test("renders a capped graph subset for a large repository", async ({
  page,
}) => {
  await page.goto("/");
  await upload(page, "large-project.zip", largeGraphZip);

  const graphSummary = page.getByTestId("graph-render-summary");
  await graphSummary.scrollIntoViewIfNeeded();
  await expect(graphSummary).toContainText("200 of 210 file nodes");
  await expect(graphSummary).toContainText("50 of 60 opaque references");
  await expect(graphSummary).toContainText("500 of 690 edges");
  await expect(graphSummary).toContainText("10 files omitted");
  await expect(graphSummary).toContainText("190 edges omitted");
  await expect(
    page.getByText(
      /omitted items are not evidence that the corresponding relationships are absent/,
    ),
  ).toBeVisible();
});
