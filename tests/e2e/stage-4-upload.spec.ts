import { expect, test, type Page } from "@playwright/test";

import { PROCESSING_LIMITS } from "../../src/lib/analysis/limits";
import { createZip } from "../fixtures/zip";

const zip = createZip([
  {
    name: "field-project/package.json",
    content: Buffer.from('{"name":"field-project"}'),
  },
  {
    name: "field-project/src/index.ts",
    content: Buffer.from("// TODO: check the sample\nexport {};\n"),
  },
]);

async function selectProject(page: Page) {
  await page.getByTestId("archive-input").setInputFiles({
    name: "field-project.zip",
    mimeType: "application/zip",
    buffer: zip,
  });
}

test("selects an archive, analyses it, and hands the report to its route", async ({
  page,
}) => {
  await page.route("**/api/analyses", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: /Every codebase/ }),
  ).toBeVisible();
  await selectProject(page);
  await expect(page.getByText("field-project.zip")).toBeVisible();
  await page.getByRole("button", { name: "Start investigation" }).click();
  await expect(page.getByTestId("analysis-loading")).toBeVisible();
  await expect(page.getByTestId("analysis-success")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId("analysis-success")).toContainText(
    "field-project",
  );
  await page.getByTestId("view-report").click();

  await expect(page).toHaveURL(
    /\/analyses\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  await expect(
    page.getByRole("heading", { name: "field-project", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "TODO marker", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "field-project", exact: true }),
  ).toBeVisible();
});

test("supports drag and drop file selection", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(
    (bytes) => {
      const zone = document.querySelector('[data-testid="drop-zone"]');
      if (zone === null) throw new Error("Missing drop zone");
      const transfer = new DataTransfer();
      transfer.items.add(
        new File([new Uint8Array(bytes)], "dropped.zip", {
          type: "application/zip",
        }),
      );
      zone.dispatchEvent(
        new DragEvent("drop", { bubbles: true, dataTransfer: transfer }),
      );
    },
    [...zip],
  );

  await expect(page.getByText("dropped.zip")).toBeVisible();
});

test("rejects invalid extension and oversized archives in the browser", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByTestId("archive-input").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not an archive"),
  });
  await expect(page.getByTestId("upload-error")).toContainText(
    "accepts ZIP archives only",
  );

  await page.getByTestId("archive-input").setInputFiles({
    name: "too-large.zip",
    mimeType: "application/zip",
    buffer: Buffer.alloc(PROCESSING_LIMITS.maxArchiveBytes + 1),
  });
  await expect(page.getByTestId("upload-error")).toContainText(
    "The limit is 25 MiB",
  );
});

test("shows loading state, prevents duplicate submissions, and supports retry", async ({
  page,
}) => {
  let requestCount = 0;
  await page.route("**/api/analyses", async (route) => {
    requestCount += 1;
    await new Promise((resolve) => setTimeout(resolve, 350));
    if (requestCount === 1) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "INTERNAL_ERROR",
            message: "The archive could not be analyzed. Please try again.",
          },
        }),
      });
      return;
    }
    await route.continue();
  });
  await page.goto("/");
  await selectProject(page);
  await page.getByRole("button", { name: "Start investigation" }).click();
  await expect(page.getByTestId("analysis-loading")).toBeVisible();
  await page.locator("form").evaluate((form) => {
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
  await expect(page.getByTestId("upload-error")).toBeVisible();
  expect(requestCount).toBe(1);

  await page.getByRole("button", { name: "Start investigation" }).click();
  await expect(page.getByTestId("analysis-success")).toBeVisible({
    timeout: 15_000,
  });
  expect(requestCount).toBe(2);
});
