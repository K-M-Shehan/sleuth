import { expect, test } from "@playwright/test";

test("serves the Stage 1 application shell", async ({ page }) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: "Digital Archaeologist" }),
  ).toBeVisible();
  await expect(page.getByTestId("foundation-status")).toHaveText(
    "Stage 1 foundation ready",
  );
});
