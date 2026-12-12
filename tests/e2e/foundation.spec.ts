import { expect, test } from "@playwright/test";

test("serves the Stage 4 upload experience", async ({ page }) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: "Digital Archaeologist" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Bring a project archive" }),
  ).toBeVisible();
  await expect(page.getByTestId("drop-zone")).toContainText(
    "Drop your project ZIP here",
  );
});
