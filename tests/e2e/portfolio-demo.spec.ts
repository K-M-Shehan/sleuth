import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { analysisResultSchema } from "../../src/lib/analysis/schema";

const screenshotDirectory = resolve(process.cwd(), "docs/screenshots");

function screenshotPath(name: string): string {
  return resolve(screenshotDirectory, name);
}

async function captureSectionViewport(
  page: Page,
  sectionId: string,
  name: string,
) {
  await page.evaluate((id) => {
    const section = document.getElementById(id);
    const navigation = document.querySelector(
      'nav[aria-label="Report sections"]',
    );
    if (section === null) return;
    const navigationHeight =
      navigation instanceof HTMLElement ? navigation.offsetHeight : 0;
    const sectionTop = section.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, Math.max(0, sectionTop - navigationHeight - 16));
  }, sectionId);
  await page.screenshot({ path: screenshotPath(name) });
}

test("analyzes Lantern Ledger through the real upload flow and captures portfolio screens", async ({
  page,
}) => {
  await mkdir(screenshotDirectory, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sleuth" })).toBeVisible();
  await page.screenshot({
    path: screenshotPath("01-upload.png"),
    fullPage: true,
  });

  const demoArchive = await readFile(
    resolve(process.cwd(), "public/lantern-ledger-demo.zip"),
  );
  const sampleLink = page.getByRole("link", {
    name: "Try the synthetic sample archive",
  });
  const downloadPromise = page.waitForEvent("download");
  await sampleLink.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("lantern-ledger-demo.zip");

  await page.getByTestId("archive-input").setInputFiles({
    name: "lantern-ledger-demo.zip",
    mimeType: "application/zip",
    buffer: demoArchive,
  });
  await page.route("**/api/analyses", async (route) => {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_500));
    await route.continue();
  });
  const analysisResponsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/analyses" &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Start investigation" }).click();
  await expect(page.getByTestId("analysis-loading")).toBeVisible();
  await page.screenshot({
    path: screenshotPath("02-analysis-loading.png"),
    fullPage: true,
  });
  const analysisResponse = await analysisResponsePromise;
  expect(analysisResponse.ok()).toBe(true);
  const result = analysisResultSchema.parse(await analysisResponse.json());
  await expect(page.getByTestId("analysis-success")).toContainText(
    "lantern-ledger",
  );
  await page.unroute("**/api/analyses");

  expect(result.repository.rootName).toBe("lantern-ledger");
  expect(result.report.fingerprint.manifests.map(({ path }) => path)).toEqual(
    expect.arrayContaining(["package.json", "requirements.txt"]),
  );
  expect(
    result.report.fingerprint.languages.map(({ language }) => language),
  ).toEqual(expect.arrayContaining(["TypeScript", "Python"]));
  expect(result.report.fingerprint.frameworks.map(({ name }) => name)).toEqual(
    expect.arrayContaining(["React", "Express", "Vite"]),
  );

  const todoTitles = result.modules.todos.findings.map(
    ({ title }) => title.split(" ")[0],
  );
  expect(todoTitles).toEqual(
    expect.arrayContaining(["TODO", "FIXME", "HACK", "BUG"]),
  );

  const { dependencyGraph, architecture } = result.report;
  expect(dependencyGraph.edges).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fromPath: "src/catalog/registry.ts",
        toPath: "src/catalog/normalize.ts",
        resolution: "resolved",
      }),
      expect.objectContaining({
        fromPath: "src/catalog/normalize.ts",
        toPath: "src/catalog/registry.ts",
        resolution: "resolved",
      }),
    ]),
  );
  const externalSpecifiers = dependencyGraph.edges
    .filter((edge) => edge.resolution === "external")
    .map((edge) => edge.moduleSpecifier);
  expect(externalSpecifiers).toEqual(
    expect.arrayContaining(["express", "react"]),
  );
  expect(
    dependencyGraph.edges.some(
      (edge) =>
        edge.resolution === "unresolved" &&
        edge.moduleSpecifier === "./readers/legacy-archive-reader",
    ),
  ).toBe(true);
  expect(architecture.circularDependencies).toEqual(
    expect.arrayContaining([
      expect.arrayContaining([
        "src/catalog/normalize.ts",
        "src/catalog/registry.ts",
      ]),
    ]),
  );
  expect(
    architecture.potentialHotspots.some(
      (hotspot) => hotspot.path === "src/catalog/registry.ts",
    ),
  ).toBe(true);

  await page.getByTestId("view-report").click();
  await expect(
    page.getByRole("heading", { name: "lantern-ledger" }),
  ).toBeVisible();
  await expect(page.locator("#project-anatomy")).toContainText(
    "Possible React",
  );
  await expect(page.locator("#project-anatomy")).toContainText(
    "Possible Express",
  );
  await expect(page.locator("#project-anatomy")).toContainText("Possible Vite");
  await expect(page.locator("#excavation-overview")).toContainText("Python");
  await page.setViewportSize({ width: 1440, height: 1100 });
  await captureSectionViewport(
    page,
    "excavation-overview",
    "03-excavation-overview.png",
  );

  const graph = page.locator("#dependency-archaeology");
  await graph.scrollIntoViewIfNeeded();
  await expect(graph).toContainText("Circular dependency candidates");
  await expect(graph).toContainText("Frequently referenced files");
  await graph.getByTestId("dependency-graph-reference-node").first().click();
  await expect(page.getByTestId("graph-selection")).toContainText("external");
  await graph.screenshot({
    path: screenshotPath("04-dependency-archaeology.png"),
  });

  const unfinishedWork = page.locator("#forgotten-work");
  await unfinishedWork.scrollIntoViewIfNeeded();
  await expect(unfinishedWork).toContainText("TODO marker");
  await expect(unfinishedWork).toContainText("FIXME marker");
  await unfinishedWork.screenshot({
    path: screenshotPath("05-forgotten-work.png"),
  });

  const evidenceLink = unfinishedWork.getByRole("link", {
    name: /Evidence · src\/catalog\/normalize\.ts:/,
  });
  await evidenceLink.click();
  const evidenceDetail = page.locator("details[id^='evidence-todo-'][open]");
  await expect(evidenceDetail).toContainText(
    "FIXME: Preserve the original cabinet label",
  );
  const evidenceCard = unfinishedWork
    .getByTestId("finding-card")
    .filter({ has: evidenceDetail })
    .first();
  await evidenceCard.screenshot({
    path: screenshotPath("06-evidence-detail.png"),
  });

  const narrative = page.locator("#archaeological-report");
  await narrative.scrollIntoViewIfNeeded();
  await expect(narrative).toContainText("Observed facts");
  await expect(narrative).toContainText("Possible interpretations");
  await page.setViewportSize({ width: 1440, height: 1250 });
  await captureSectionViewport(
    page,
    "archaeological-report",
    "07-archaeological-report.png",
  );
});
