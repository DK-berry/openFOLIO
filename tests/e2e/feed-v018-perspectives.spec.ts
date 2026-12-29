import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openRepository } from "@/server/db";
import { annotationToken } from "../../src/shared/pdf-access";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==";

function buildPdfFromStreams(pages: Array<{ stream: string }>): Buffer {
  const objects: string[] = [];
  const pageObjNums: number[] = [];
  const fontObjNum = 3 + pages.length * 2;
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push("");
  for (let i = 0; i < pages.length; i++) {
    const pageObjNum = 3 + i * 2;
    const contentObjNum = 4 + i * 2;
    pageObjNums.push(pageObjNum);
    const stream = pages[i]!.stream.trim() + "\n";
    objects.push(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjNum} 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`,
    );
  }
  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`;
  objects.push(
    `${fontObjNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
  );
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += obj;
  }
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

function buildRichAcademicPdf(): Buffer {
  return buildPdfFromStreams([
    {
      stream: `
BT /F1 16 Tf 50 740 Td (Attention Is All You Need) Tj ET
BT /F1 11 Tf 50 715 Td (Ashish Vaswani, Noam Shazeer, Niki Parmar, Jakob Uszkoreit) Tj ET
BT /F1 10 Tf 50 680 Td (We propose the Transformer, a simple network architecture based solely on attention.) Tj ET
`,
    },
    {
      stream: `
BT /F1 13 Tf 50 748 Td (3. Model Architecture) Tj ET
q
0.96 0.97 0.99 rg 72 470 468 240 re f
0.18 0.34 0.62 RG 1.4 w 72 470 468 240 re S
0.89 0.93 0.99 rg 104 510 156 168 re f
0.18 0.34 0.62 RG 1.2 w 104 510 156 168 re S
0.91 0.96 0.92 rg 346 510 162 168 re f
0.15 0.48 0.28 RG 1.2 w 346 510 162 168 re S
Q
BT /F1 11 Tf 146 652 Td (Encoder Stack) Tj ET
BT /F1 11 Tf 390 652 Td (Decoder Stack) Tj ET
BT /F1 10 Tf 72 446 Td (Figure 1: The Transformer encoder-decoder model architecture with stacked self-attention.) Tj ET
q
0.97 0.97 0.96 rg 90 302 432 48 re f
0.75 0.76 0.78 RG 0.8 w 90 302 432 48 re S
Q
BT /F1 12 Tf 112 322 Td (Attention(Q, K, V) = softmax( (Q K^T) / sqrt(d_k) ) V        (1)) Tj ET
BT /F1 10 Tf 50 278 Td (where Q denotes queries, K denotes keys of dimension d_k, and V denotes value vectors.) Tj ET
BT /F1 10 Tf 50 256 Td (Multi-head attention projects queries with learned linear projections:) Tj ET
q
0.97 0.97 0.96 rg 90 194 432 46 re f
0.75 0.76 0.78 RG 0.8 w 90 194 432 46 re S
Q
BT /F1 11 Tf 106 213 Td (MultiHead(Q, K, V) = Concat(head_1, ..., head_h) W^O        (2)) Tj ET
BT /F1 10 Tf 50 170 Td (where head_i = Attention(Q W_i^Q, K W_i^K, V W_i^V) and h = 8 parallel layers.) Tj ET
`,
    },
    {
      stream: `
BT /F1 13 Tf 50 748 Td (3.2.2 Multi-Head Attention Architecture) Tj ET
q
0.96 0.97 0.99 rg 72 470 468 240 re f
0.22 0.36 0.64 RG 1.4 w 72 470 468 240 re S
0.91 0.95 0.99 rg 96 520 120 140 re f
0.22 0.36 0.64 RG 1.1 w 96 520 120 140 re S
0.95 0.92 0.99 rg 246 520 120 140 re f
0.42 0.28 0.68 RG 1.1 w 246 520 120 140 re S
Q
BT /F1 11 Tf 114 636 Td (Linear Q/K/V) Tj ET
BT /F1 11 Tf 262 636 Td (Scaled Dot-Prod) Tj ET
BT /F1 10 Tf 72 446 Td (Figure 2: Multi-Head Attention consists of parallel scaled dot-product layers.) Tj ET
`,
    },
    {
      stream: `
BT /F1 13 Tf 50 748 Td (6. Results and Ablation Study) Tj ET
BT /F1 10 Tf 50 726 Td (We evaluate on WMT 2014 English-to-German and English-to-French benchmarks.) Tj ET
BT /F1 10 Tf 72 694 Td (Table 1: Machine translation BLEU scores on WMT 2014 benchmarks.) Tj ET
q
0.96 0.96 0.95 rg 72 650 468 28 re f
0.35 0.38 0.42 RG 1.1 w 72 678 m 540 678 l S
0.35 0.38 0.42 RG 1.1 w 72 572 m 540 572 l S
Q
BT /F1 10 Tf 82 660 Td (Model) Tj 210 0 Td (EN-DE BLEU) Tj 95 0 Td (EN-FR BLEU) Tj ET
BT /F1 10 Tf 82 633 Td (ByteNet) Tj 210 0 Td (23.75) Tj 95 0 Td (-) Tj ET
BT /F1 10 Tf 82 607 Td (ConvS2S) Tj 210 0 Td (25.16) Tj 95 0 Td (40.46) Tj ET
BT /F1 10 Tf 82 581 Td (Transformer (big)) Tj 210 0 Td (28.40) Tj 95 0 Td (41.80) Tj ET
BT /F1 10 Tf 72 512 Td (Table 2: Ablation variations evaluated on newstest2013.) Tj ET
q
0.96 0.96 0.95 rg 72 470 468 26 re f
0.35 0.38 0.42 RG 1.1 w 72 496 m 540 496 l S
0.35 0.38 0.42 RG 1.1 w 72 418 m 540 418 l S
Q
BT /F1 10 Tf 82 479 Td (Variant) Tj 160 0 Td (Heads h) Tj 90 0 Td (BLEU) Tj ET
BT /F1 10 Tf 82 453 Td (Base (h=8)) Tj 160 0 Td (8) Tj 90 0 Td (25.8) Tj ET
BT /F1 10 Tf 82 427 Td (Single-head (h=1)) Tj 160 0 Td (1) Tj 90 0 Td (24.9) Tj ET
`,
    },
  ]);
}

function buildTextOnlyPdf(): Buffer {
  return buildPdfFromStreams([
    {
      stream: `
BT /F1 15 Tf 50 740 Td (Position Paper: On Open Reproducibility in Empirical Studies) Tj ET
BT /F1 10 Tf 50 706 Td (This position paper discusses community norms for sharing datasets and evaluation scripts) Tj ET
BT /F1 10 Tf 50 690 Td (without relying on architectural diagrams, result tables, or numbered display equations.) Tj ET
BT /F1 10 Tf 50 658 Td (Clear provenance between experimental setups and reported metrics improves scientific trust.) Tj ET
`,
    },
  ]);
}

function attachErrorGuards(
  page: Page,
  options?: { allow500ForPdf?: boolean },
) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (
      options?.allow500ForPdf &&
      text.includes("status of 500") &&
      text.includes("Failed to load resource")
    ) {
      return;
    }
    consoleErrors.push(text);
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  return { consoleErrors, pageErrors };
}

async function openTriageSafely(page: Page, retryLabel = "重试") {
  await page.goto("/triage", { waitUntil: "networkidle" });
  const retry = page.getByRole("button", { name: retryLabel, exact: true });
  if (await retry.isVisible().catch(() => false)) {
    await retry.click();
  }
  await expect(
    page.locator('[data-active-slide="true"] [data-story-card="true"]'),
  ).toBeVisible({ timeout: 15_000 });
}

async function cleanupFixture(
  request: APIRequestContext,
  ids: {
    radarIds: string[];
    paperIds: string[];
    venueIds: string[];
    directionIds: string[];
    clearDesk?: boolean;
  },
) {
  if (ids.radarIds.length > 0 && process.env.FOLIO_DB_PATH) {
    const repo = openRepository(process.env.FOLIO_DB_PATH);
    try {
      for (const rid of ids.radarIds) {
        repo.client.prepare("DELETE FROM radar_items WHERE id = ?").run(rid);
      }
    } finally {
      repo.client.close();
    }
  } else {
    for (const rid of ids.radarIds) {
      await request
        .post(`/api/radar/${rid}/triage`, { data: { action: "dismiss" } })
        .catch(() => undefined);
    }
  }
  for (const pid of ids.paperIds) {
    await request.delete(`/api/papers/${pid}`).catch(() => undefined);
  }
  for (const vid of ids.venueIds) {
    await request.delete(`/api/venues/${vid}`).catch(() => undefined);
  }
  for (const did of ids.directionIds) {
    await request.delete(`/api/directions/${did}`).catch(() => undefined);
  }
  if (ids.clearDesk) {
    const deskRes = await request.get("/api/desk").catch(() => null);
    if (deskRes?.ok()) {
      const data = (await deskRes.json()) as { items?: Array<{ id: string }> };
      for (const entry of data.items ?? []) {
        await request.delete(`/api/desk/${entry.id}`).catch(() => undefined);
      }
    }
  }
}

test.describe("v0.18.0 Line A five-perspective feed, unclipped PDF discovery & cross-line contracts", () => {
  test.setTimeout(120_000);

  test("unclipped PDF auto-discovery, 5 perspectives, horizontal same-paper swipe, exact Fig-2 Desk & Reader jump, guards, and C/D signals", async ({
    page,
    request,
    context,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page);
    await context.addInitScript(() => {
      localStorage.setItem("openfolio:onboarding-dismissed", "1");
    });

    const cleanup = {
      radarIds: [] as string[],
      paperIds: [] as string[],
      venueIds: [] as string[],
      directionIds: [] as string[],
      clearDesk: true,
    };

    const uid = randomUUID().slice(0, 8);
    const arxiv1 = `1706.${String(Math.floor(10000 + Math.random() * 89999))}`;

    try {
      await request.put("/api/profile", {
        data: {
          markdown: "# Researcher\nFocusing on Scaled Dot-Product Attention.",
          details: {
            researchLines: ["Efficient Attention"],
            theories: ["Scaled Dot-Product Attention"],
            technologies: ["PyTorch"],
            preferences: [],
            exclusions: [],
          },
        },
      });

      const venue = await (
        await request.post("/api/venues", {
          data: {
            abbr: "NeurIPS",
            fullName: "Advances in Neural Information Processing Systems",
            kind: "conference",
            rankSystem: "ccf",
            rankValue: "CCF A",
            connectorType: "openreview",
            homeUrl: "https://neurips.cc",
          },
        })
      ).json();
      cleanup.venueIds.push(venue.id);

      const dir = await (
        await request.post("/api/directions", {
          data: {
            slug: `eff-attn-${uid}`,
            name: "高效序列建模",
            keywords: ["attention", "transformer"],
          },
        })
      ).json();
      cleanup.directionIds.push(dir.id);

      const r1 = await (
        await request.post("/api/radar", {
          data: {
            venueId: venue.id,
            uniqueKey: `arxiv:${arxiv1}`,
            title: "Attention Is All You Need",
            authors: ["Ashish Vaswani", "Noam Shazeer"],
            publishedAt: "2017-06-12",
            arxivId: arxiv1,
            abstract:
              "We propose the Transformer architecture based solely on attention mechanisms. Our model achieves 28.4 BLEU on WMT 2014 English-to-German and 41.8 BLEU on English-to-French.",
            externalUrl: "https://arxiv.org/abs/1706.03762",
            oaPdfUrl: "https://arxiv.org/pdf/1706.03762.pdf",
            citationCount: 120000,
            aiScore: 99,
            aiTldr:
              "完全舍弃循环与卷积，仅靠多头自注意力实现序列建模\n做法：堆叠缩放点积注意力与多头投影替代递归。\n发现：WMT 2014 英德达 28.4 BLEU、英发达 41.8 BLEU。",
            aiTransferNote: "可将多头消融框架迁移到长序列评测基线。",
            matchedDirectionIds: [dir.id],
          },
        })
      ).json();
      cleanup.radarIds.push(r1.id);

      const r2 = await (
        await request.post("/api/radar", {
          data: {
            venueId: venue.id,
            uniqueKey: `title:flash-abs-${uid}`,
            title: "FlashAttention: IO-Aware Exact Attention",
            authors: ["Tri Dao", "Christopher Re"],
            publishedAt: "2022-05-27",
            abstract:
              "We propose FlashAttention, an IO-aware exact attention algorithm achieving 15% speedup on BERT-large and 3x speedup on GPT-2.",
            externalUrl: "https://arxiv.org/abs/2205.14135",
            oaPdfUrl: "https://arxiv.org/pdf/2205.14135.pdf",
            citationCount: 4800,
            aiScore: 95,
            aiTldr: "通过分块减少 HBM 读写\n做法：按 SRAM 分块归约 softmax。\n发现：GPT-2 提速 3 倍。",
            aiTransferNote: "适合对照分析块大小与吞吐曲线。",
            matchedDirectionIds: [dir.id],
          },
        })
      ).json();
      cleanup.radarIds.push(r2.id);

      // Import unclipped 4-page PDF for Paper 1 (ZERO manual clips!)
      const impRes = await request.post("/api/papers/import", {
        multipart: {
          title: "Attention Is All You Need",
          arxivId: arxiv1,
          file: {
            name: "attention-unclipped.pdf",
            mimeType: "application/pdf",
            buffer: buildRichAcademicPdf(),
          },
        },
      });
      expect(impRes.ok(), await impRes.text()).toBe(true);
      const imp = await impRes.json();
      const paper1Id: string = imp.paper.id;
      const paper1Attachment = annotationToken(imp.paper)!;
      cleanup.paperIds.push(paper1Id);

      // Capture C.md explore and D.md interest-signal (plus verify deprecated folio:feed-signal is NEVER emitted)
      await page.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__explores = [];
        w.__interestSignals = [];
        w.__legacyFeedSignals = [];
        window.addEventListener("folio:explore", (ev) => {
          (w.__explores as unknown[]).push((ev as CustomEvent).detail);
        });
        window.addEventListener("folio:interest-signal", (ev) => {
          (w.__interestSignals as unknown[]).push((ev as CustomEvent).detail);
        });
        window.addEventListener("folio:feed-signal", (ev) => {
          (w.__legacyFeedSignals as unknown[]).push((ev as CustomEvent).detail);
        });
      });

      await page.setViewportSize({ width: 1440, height: 900 });
      await openTriageSafely(page);

      const activeSlide = page.locator('[data-active-slide="true"]');
      await expect(activeSlide).toHaveAttribute("data-paper-id", r1.id);
      await expect(activeSlide).toHaveAttribute("data-active-perspective", "overview");

      // Unclipped PDF auto-discovers 2 Model figs, 2 Experiment tables, 2 Formulas
      await expect(activeSlide.locator('[data-lens-count="model"]')).toHaveText("2", {
        timeout: 15_000,
      });
      await expect(activeSlide.locator('[data-lens-count="experiment"]')).toHaveText("2");
      await expect(activeSlide.locator('[data-lens-count="formula"]')).toHaveText("2");
      await expect(activeSlide.locator('[data-overview-visual-preview="true"]')).toBeVisible();

      // Switch to Model perspective via explicit clickable tab
      await activeSlide.locator('[data-perspective-tab="model"]').click();
      await expect(activeSlide).toHaveAttribute("data-active-perspective", "model");
      const deck = activeSlide.locator('[data-horizontal-deck="true"]');
      await expect(deck.locator("img")).toBeVisible();
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("1 / 2");
      await expect(deck).toContainText("Figure 1:");

      // Toggle bilingual explanation cleanly
      await activeSlide.getByRole("button", { name: "中英对照" }).click();
      await expect(activeSlide).toContainText("English Note");

      // Horizontal wheel swipe switches Figure 1 -> Figure 2 within SAME paper & SAME perspective
      const deckBox = (await deck.boundingBox())!;
      await page.mouse.move(deckBox.x + deckBox.width / 2, deckBox.y + deckBox.height / 2);
      await page.mouse.wheel(95, 0);
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("2 / 2");
      await expect(activeSlide).toHaveAttribute("data-paper-id", r1.id);
      await expect(activeSlide).toHaveAttribute("data-active-perspective", "model");
      await expect(deck).toContainText("Figure 2:");
      await expect(deck).toHaveAttribute("data-deck-page", "3");
      await expect(deck.locator('[data-region-jump-btn="true"]')).toContainText("原页 P.3");

      // Horizontal swipe alone MUST NOT emit figure_zoom!
      const signalsAfterSwipe = await page.evaluate(
        () => (window as unknown as { __interestSignals: Array<{ signalKind: string }> }).__interestSignals,
      );
      expect(signalsAfterSwipe.filter((s) => s.signalKind === "figure_zoom")).toHaveLength(0);

      // End-of-deck boundary horizontal swipe MUST NOT cross paper or perspective
      await page.mouse.wheel(120, 0);
      await page.waitForTimeout(250);
      await expect(activeSlide).toHaveAttribute("data-paper-id", r1.id);
      await expect(activeSlide).toHaveAttribute("data-active-perspective", "model");
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("2 / 2");

      // Fast diagonal swipe MUST NOT accidentally switch back to 1 / 2
      await page.mouse.wheel(-55, 65);
      await page.waitForTimeout(250);
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("2 / 2");

      // Active text selection inside the card MUST block horizontal swipe
      await page.evaluate(() => {
        const cap = document.querySelector('[data-active-slide="true"] [data-horizontal-deck="true"] p');
        if (cap && cap.firstChild) {
          const range = document.createRange();
          range.selectNodeContents(cap.firstChild);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
      });
      await page.mouse.wheel(-110, 0);
      await page.waitForTimeout(250);
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("2 / 2");
      await page.evaluate(() => window.getSelection()?.removeAllRanges());

      // Put 2nd figure on Desk ("放到手边") and verify exact page=3 anchor in real PATCH /api/desk response
      const deskPatchPromise = page.waitForResponse(
        (res) =>
          new URL(res.url()).pathname === "/api/desk" &&
          res.request().method() === "PATCH",
      );
      await deck.getByRole("button", { name: /放到手边/ }).click();
      const deskPatchRes = await deskPatchPromise;
      expect(deskPatchRes.ok(), await deskPatchRes.text()).toBe(true);
      const deskSnap = (await deskPatchRes.json()) as {
        items: Array<{
          id: string;
          paperId?: string | null;
          anchor?: {
            page?: number;
            version?: string;
            selection?: { text?: string; rects?: unknown[] };
          } | null;
        }>;
      };
      const fig2Entry = deskSnap.items.find(
        (x) => x.paperId === paper1Id && x.anchor?.page === 3,
      );
      expect(fig2Entry).toBeTruthy();
      expect(fig2Entry!.anchor?.selection?.text).toContain("Figure 2");
      expect(fig2Entry!.anchor?.selection?.rects?.length).toBeGreaterThan(0);

      // Explore 2nd figure ("沿此图探索") dispatches exact C.md folio:explore payload
      await deck.locator('[data-region-explore-btn="true"]').click();
      const explores = await page.evaluate(
        () =>
          (
            window as unknown as {
              __explores: Array<{
                paperId: string;
                page?: number;
                attachment?: string;
                kind: string;
                text?: string;
                rect?: unknown;
                temporarySessionId?: string;
              }>;
            }
          ).__explores,
      );
      expect(explores).toHaveLength(1);
      expect(explores[0]).toMatchObject({
        paperId: paper1Id,
        page: 3,
        attachment: paper1Attachment,
        kind: "figure",
      });
      expect(explores[0]!.rect).toBeTruthy();
      expect(explores[0]!.temporarySessionId).toBeTruthy();
      expect((explores[0]!.text ?? "").length).toBeLessThanOrEqual(240);

      // Zoom Figure 2 -> emits genuine figure_zoom signal AND blocks horizontal swipe while zoomed
      await deck.locator('[data-region-zoom-btn="true"]').click();
      await expect(deck.locator('[data-zoomed="true"]')).toBeVisible();
      await page.mouse.wheel(-120, 0);
      await page.waitForTimeout(250);
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("2 / 2");
      await deck.locator('[data-region-zoom-btn="true"]').click();

      const zoomSignals = await page.evaluate(
        () =>
          (
            window as unknown as {
              __interestSignals: Array<{
                signalKind: string;
                paperId?: string;
                page?: number;
                attachment?: string;
                occurredAt?: number;
              }>;
            }
          ).__interestSignals.filter((s) => s.signalKind === "figure_zoom"),
      );
      expect(zoomSignals).toHaveLength(1);
      expect(zoomSignals[0]).toMatchObject({
        signalKind: "figure_zoom",
        paperId: paper1Id,
        page: 3,
        attachment: paper1Attachment,
      });
      expect(typeof zoomSignals[0]!.occurredAt).toBe("number");

      // Experiment perspective: parsed verbatim table + Table 1 -> Table 2 horizontal swipe
      await activeSlide.locator('[data-perspective-tab="experiment"]').click();
      await expect(activeSlide).toContainText("WMT 2014");
      await expect(activeSlide.locator("table")).toContainText("Transformer (big)");
      await expect(activeSlide.locator("table")).toContainText("28.40");
      await activeSlide.locator('[data-deck-next="true"]').click();
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("2 / 2");
      await expect(activeSlide.locator("table")).toContainText("Single-head (h=1)");

      // Formula perspective: Eq. (1) clean symbol note without bleed + revisit signal on 2nd visit
      await activeSlide.locator('[data-perspective-tab="formula"]').click();
      await expect(activeSlide).toContainText("where Q denotes queries");
      await expect(activeSlide).not.toContainText("Multi-head attention projects queries");
      await activeSlide.locator('[data-deck-next="true"]').click();
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("2 / 2");
      await activeSlide.locator('[data-deck-prev="true"]').click();
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("1 / 2");

      const revisitSignals = await page.evaluate(
        () =>
          (
            window as unknown as {
              __interestSignals: Array<{ signalKind: string; revisitCount?: number }>;
            }
          ).__interestSignals.filter((s) => s.signalKind === "formula_revisit"),
      );
      expect(revisitSignals.length).toBeGreaterThanOrEqual(1);
      expect(revisitSignals[0]!.revisitCount).toBe(2);

      // Inspiration perspective: real profile overlap + matched direction + AI transfer note
      await activeSlide.locator('[data-perspective-tab="inspiration"]').click();
      await expect(activeSlide).toContainText("Scaled Dot-Product Attention");
      await expect(activeSlide).toContainText("高效序列建模");
      await expect(activeSlide).toContainText("可将多头消融框架迁移到长序列评测基线");

      // Return Paper 1 to Model (retains Figure 2 at 2 / 2!) -> vertical switch to Paper 2 -> back to Paper 1 (no cross-bleed!)
      await activeSlide.locator('[data-perspective-tab="model"]').click();
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("2 / 2");

      await page.getByRole("button", { name: "下一篇" }).click();
      await expect(activeSlide).toHaveAttribute("data-paper-id", r2.id);
      await expect(activeSlide).toHaveAttribute("data-active-perspective", "overview");

      // Paper 2 (abstract-only) shows honest degradation on Model
      await activeSlide.locator('[data-perspective-tab="model"]').click();
      await expect(activeSlide).toContainText("新抓取条目仅有摘要，暂无原图");
      await expect(activeSlide.locator('[data-switch-library-visuals="true"]')).toBeVisible();

      // Switch back vertically to Paper 1 -> still Model at 2 / 2!
      await page.getByRole("button", { name: "上一篇" }).click();
      await expect(activeSlide).toHaveAttribute("data-paper-id", r1.id);
      await expect(activeSlide).toHaveAttribute("data-active-perspective", "model");
      await expect(activeSlide.locator('[data-deck-counter="true"]')).toHaveText("2 / 2");

      // Click "原页 P.3" on Figure 2 -> lands on /reader/{paper1Id}?page=3&inspect=figure&attachment=...&rect=...
      await activeSlide.locator('[data-region-jump-btn="true"]').click();
      await expect(page).toHaveURL(
        new RegExp(`/reader/${paper1Id}\\?page=3&inspect=figure&attachment=`),
      );
      expect(new URL(page.url()).searchParams.get("rect")).toBeTruthy();

      // Verify ZERO legacy folio:feed-signal events were ever dispatched
      const legacyCount = await page.evaluate(
        () => (window as unknown as { __legacyFeedSignals: unknown[] }).__legacyFeedSignals.length,
      );
      expect(legacyCount).toBe(0);
      expect(await page.locator("kbd").count()).toBe(0);
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await cleanupFixture(request, cleanup);
    }
  });

  test("library回刷, no-structure PDF degradation, PDF error recovery without blocking next paper, and Line B regions API adapter", async ({
    page,
    request,
    context,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page, {
      allow500ForPdf: true,
    });
    await context.addInitScript(() => {
      localStorage.setItem("openfolio:onboarding-dismissed", "1");
    });

    const cleanup = {
      radarIds: [] as string[],
      paperIds: [] as string[],
      venueIds: [] as string[],
      directionIds: [] as string[],
    };

    try {
      // Paper A: unclipped text-only PDF (no figures/tables/formulas)
      const impText = await (
        await request.post("/api/papers/import", {
          multipart: {
            title: "Position Paper: Open Reproducibility",
            file: {
              name: "position.pdf",
              mimeType: "application/pdf",
              buffer: buildTextOnlyPdf(),
            },
          },
        })
      ).json();
      const textPaperId: string = impText.paper.id;
      cleanup.paperIds.push(textPaperId);

      // Paper B: PDF with a manually clipped Gallery figure
      const impClip = await (
        await request.post("/api/papers/import", {
          multipart: {
            title: "Clipped Visual Benchmark Study",
            file: {
              name: "clipped.pdf",
              mimeType: "application/pdf",
              buffer: buildRichAcademicPdf(),
            },
          },
        })
      ).json();
      const clipPaperId: string = impClip.paper.id;
      const clipAttachment = annotationToken(impClip.paper)!;
      cleanup.paperIds.push(clipPaperId);

      const clipRes = await request.post(`/api/papers/${clipPaperId}/highlights/area`, {
        multipart: {
          attachment: clipAttachment,
          image: {
            name: "clip-arch.png",
            mimeType: "image/png",
            buffer: Buffer.from(SAMPLE_PNG_BASE64, "base64"),
          },
          page: "2",
          rects: JSON.stringify([{ x: 0.1, y: 0.1, width: 0.6, height: 0.3 }]),
          color: "#93C5FD",
          annotation: "Architecture clip from gallery",
          label: "Figure 1",
        },
      });
      expect(clipRes.ok()).toBeTruthy();

      // Enable Line B HTTP adapter path and mock POST /api/reader/regions for clipPaperId
      const bRequests: Array<{ paperId?: string; page?: number; attachment?: string; hasSession: boolean }> = [];
      await page.addInitScript(() => {
        (window as unknown as Record<string, unknown>).__folioReaderRegionsEnabled = true;
      });
      await page.route("**/api/reader/regions", async (route) => {
        const req = route.request();
        const body = req.postDataJSON() as {
          paperId?: string;
          page?: number;
          attachment?: string;
        };
        bRequests.push({
          paperId: body.paperId,
          page: body.page,
          attachment: body.attachment,
          hasSession: Boolean(req.headers()["x-library-session"]),
        });
        if (body.paperId === clipPaperId && body.page === 2) {
          return route.fulfill({
            json: {
              regions: [
                {
                  id: "b-region-p2-1",
                  paperId: clipPaperId,
                  page: 2,
                  attachment: body.attachment,
                  kind: "figure",
                  rect: { x: 0.1, y: 0.12, width: 0.78, height: 0.35 },
                  caption: "Figure 1 (Line B): Encoder-Decoder Block",
                  text: "Figure 1 (Line B): Encoder-Decoder Block",
                  explanationZh: "由 B 线区域服务提供的结构化中文讲解",
                  explanationEn: "Structured English explanation from Line B regions API",
                },
              ],
            },
          });
        }
        return route.fulfill({ json: { regions: [] } });
      });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/triage?source=library", { waitUntil: "networkidle" });

      const activeSlide = page.locator('[data-active-slide="true"]');
      await expect(activeSlide).toBeVisible({ timeout: 15_000 });

      // First library paper (most recently created = Clipped Visual Benchmark Study)
      await expect(activeSlide).toContainText("Clipped Visual Benchmark Study");
      await activeSlide.locator('[data-perspective-tab="model"]').click();
      await expect(activeSlide.locator('[data-horizontal-deck="true"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect.poll(() => bRequests.length).toBeGreaterThan(0);
      expect(bRequests[0]!.hasSession).toBe(true);
      await expect(activeSlide).toContainText("图鉴剪藏原图");

      // Step vertically to text-only Position Paper -> verifies honest PDF opening excerpts + no_structure degradation
      await page.getByRole("button", { name: "下一篇" }).click();
      await expect(activeSlide).toContainText("Position Paper: Open Reproducibility");
      await expect(activeSlide.locator('[data-pdf-opening-excerpts="true"]')).toBeVisible({
        timeout: 10_000,
      });
      await activeSlide.locator('[data-perspective-tab="model"]').click();
      await expect(activeSlide).toContainText("未在本地 PDF 中可靠识别到模型图");
      await activeSlide.locator('[data-perspective-tab="formula"]').click();
      await expect(activeSlide).toContainText("本篇未检测到独立编号公式");

      // Now simulate PDF 500 error on reload for clipPaperId -> honest error card + non-blocking navigation to next paper
      await page.route(`**/api/papers/${clipPaperId}/pdf*`, (route) =>
        route.fulfill({ status: 500, body: "boom" }),
      );
      await page.goto("/triage?source=library", { waitUntil: "networkidle" });
      await expect(activeSlide).toContainText("Clipped Visual Benchmark Study");
      await page.getByRole("button", { name: "下一篇" }).click();
      await expect(activeSlide).toContainText("Position Paper: Open Reproducibility");

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await cleanupFixture(request, cleanup);
    }
  });

  test("bilingual en-US zero stray Han, dark mode, mobile 390px, reduced motion, view_dwell >= 4s, and zero duplicate D business signals", async ({
    page,
    request,
    context,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorGuards(page);
    await context.addInitScript(() => {
      localStorage.setItem("openfolio:onboarding-dismissed", "1");
    });

    const cleanup = {
      radarIds: [] as string[],
      paperIds: [] as string[],
      venueIds: [] as string[],
      directionIds: [] as string[],
    };
    const uid = randomUUID().slice(0, 8);

    try {
      const r1 = await (
        await request.post("/api/radar", {
          data: {
            uniqueKey: `title:en-dwell-${uid}`,
            title: "Scalable Sparse Attention for Long-Context Reasoning",
            authors: ["Jane Doe", "John Smith"],
            publishedAt: "2026-04-10",
            abstract:
              "We introduce a sparse block attention architecture that reduces memory by 42% on LongBench while maintaining exact recall across 128k tokens.",
            externalUrl: "https://example.org/sparse-attention",
            aiScore: 97,
            aiTldr: "Sparse block attention cuts long-context memory by 42%.",
            aiTransferNote: "Adopt block sparsity schedule as a memory baseline.",
          },
        })
      ).json();
      cleanup.radarIds.push(r1.id);

      await page.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__interestSignals = [];
        w.__legacyFeedSignals = [];
        window.addEventListener("folio:interest-signal", (ev) => {
          (w.__interestSignals as unknown[]).push((ev as CustomEvent).detail);
        });
        window.addEventListener("folio:feed-signal", (ev) => {
          (w.__legacyFeedSignals as unknown[]).push((ev as CustomEvent).detail);
        });
      });

      // 1. Reduced motion + en-US + Light/Dark + 1440/1180/390 checks
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1440, height: 900 });
      await openTriageSafely(page);

      // Switch to en-US via sidebar locale switcher
      await page.locator('[data-locale-option="en-US"]').click();
      await expect(page.locator("html")).toHaveAttribute("data-locale", "en-US");

      const activeSlide = page.locator('[data-active-slide="true"]');
      for (const tab of ["overview", "model", "experiment", "formula", "inspiration"] as const) {
        await activeSlide.locator(`[data-perspective-tab="${tab}"]`).click();
        await expect(activeSlide).toHaveAttribute("data-active-perspective", tab);
        // Zero unintended Han characters anywhere in the active card UI
        const hanInCard = await activeSlide.evaluate((el) => {
          const text = (el.textContent ?? "").replaceAll("简体中文", "");
          return /\p{Script=Han}/u.test(text);
        });
        expect(hanInCard, `Found Han text in en-US ${tab} perspective`).toBe(false);
      }

      // Verify reduced-motion has 0 running CSS animations
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);

      // Verify view_dwell >= 4000ms emits ONCE on non-overview perspective
      await activeSlide.locator('[data-perspective-tab="model"]').click();
      await page.waitForTimeout(4300);
      const dwellSignals = await page.evaluate(
        () =>
          (
            window as unknown as {
              __interestSignals: Array<{
                signalKind: string;
                view?: string;
                dwellMs?: number;
              }>;
            }
          ).__interestSignals.filter((s) => s.signalKind === "view_dwell"),
      );
      expect(dwellSignals.length).toBeGreaterThanOrEqual(1);
      expect(dwellSignals[0]!.view).toBe("model");
      expect(dwellSignals[0]!.dwellMs).toBeGreaterThanOrEqual(4000);

      // Check Dark mode + 1180x760 + Mobile 390x844 (zero horizontal overflow & all 5 tabs reachable)
      await page.evaluate(() => {
        document.documentElement.dataset.theme = "dark";
        localStorage.setItem("folio-theme", "dark");
      });
      for (const [w, h] of [
        [1180, 760],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width: w, height: h });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        );
        expect(overflow, `Horizontal overflow at ${w}x${h}`).toBe(false);
        await expect(activeSlide.locator('[data-perspective-tab="inspiration"]')).toBeVisible();
      }

      // Dismiss + Undo MUST NOT emit client-side duplicate dismiss_paper signal or legacy folio:feed-signal
      await page.setViewportSize({ width: 1440, height: 900 });
      await activeSlide.getByRole("button", { name: "Not interested" }).click();
      await page.getByRole("button", { name: "Undo" }).click();

      const allSignals = await page.evaluate(() => ({
        interest: (window as unknown as { __interestSignals: Array<{ signalKind: string }> }).__interestSignals,
        legacy: (window as unknown as { __legacyFeedSignals: unknown[] }).__legacyFeedSignals,
      }));
      expect(allSignals.legacy).toEqual([]);
      expect(
        allSignals.interest.filter((s) =>
          ["save_paper", "dismiss_paper", "desk_collect"].includes(s.signalKind),
        ),
      ).toEqual([]);

      // Restore locale & light theme so later tests in shared worker stay clean
      await page.locator('[data-locale-option="system"]').click();
      await page.evaluate(() => {
        document.documentElement.dataset.theme = "light";
        localStorage.setItem("folio-theme", "light");
      });

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await cleanupFixture(request, cleanup);
    }
  });
});
