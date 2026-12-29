import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { buildFixturePdf } from "../fixtures/reader-pdf";

test("recalls bilingual clues in two-column PDFs and ranks the requested contrasts first", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const title = "Field notes " + randomUUID();
  const columns = [
    [
      "Figure 5: Guidance for a recur-",
      "sive sorting algorithm. Four hints",
      "for students were provided.",
    ],
    [
      "This separate discussion concerns weather",
      "conditions and long-term changes to",
      "surface temperature in the Atlantic.",
    ],
  ];
  const drawing = columns
    .flatMap((lines, column) =>
      lines.map((line, i) => `BT /F1 11 Tf ${column ? 330 : 42} ${710 - 14 * i} Td (${line}) Tj ET`),
    )
    .join("\n");
  const buffer = buildFixturePdf(
    [
      "Figure 4: Guidance for a recursive sorting algorithm. Two hints for students were provided.",
      "",
      "Figure 6: Personality traits in photograph annotations. Openness: high.",
      "Figure 7: Personality traits in photograph annotations. Low openness.",
      title,
    ],
    undefined,
    { 2: drawing },
  );
  const result = await page.request.post("/api/papers/import", {
    multipart: { title, file: { name: "observations.pdf", mimeType: "application/pdf", buffer } },
  });
  expect(result.ok()).toBeTruthy();
  const requests: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/reader/discover")) requests.push(req.postData() ?? "");
  });
  await page.goto("/library");
  await page.locator("[data-discover-open]").first().click();
  const dialog = page.locator("[data-discover-dialog]");
  const first = dialog.locator("[data-discover-hit]").first();
  for (const [query, physicalPage, phrase] of [
    ["大概是讲递归排序算法的，演示里给了四种提示", "2", "recursive sorting algorithm. Four hints"],
    ["性格特质和照片标注有关的那张图，开放性偏低", "4", "Low openness"],
    ["high openness personality photograph", "3", "Openness: high"],
  ]) {
    await dialog.getByLabel("描述你记得的内容").fill(query);
    await dialog.getByRole("button", { name: "查找", exact: true }).click();
    await expect(first).toHaveAttribute("data-page", physicalPage, { timeout: 20_000 });
    await expect(first).toHaveAttribute("data-discover-hit", "figure");
    await expect(first).toContainText(title);
    await expect(first).toContainText(phrase);
    await expect(first).not.toContainText("weather");
  }
  expect(requests.some((body) => body.includes('"action":"public"'))).toBe(false);
});
