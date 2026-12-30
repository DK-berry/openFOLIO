import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { buildFixturePdf } from "../../tests/fixtures/reader-pdf.ts";

export async function verifyBrowser(engine, base, cookie) {
	const { chromium } = createRequire(join(engine, "server.js"))(
		join(engine, "node_modules/playwright-core"),
	);
	const browser = await chromium.launch({
		headless: true,
		executablePath: process.env.OPENFOLIO_BROWSER,
	});
	try {
		const ctx = await browser.newContext();
		const [name, value] = cookie.split("=");
		await ctx.addCookies([
			{ name, value, url: base, httpOnly: true, sameSite: "Strict" },
		]);
		await ctx.addInitScript(() => localStorage.setItem("folio-theme", "dark"));
		const errors = [];
		const page = await ctx.newPage();
		const diagnostics = [];
		const note = (kind, value) => {
			const text = String(value)
				.replace(/(https?:[^?\s]+)\?[^\s]+/g, "$1")
				.replace(/[a-f0-9]{64}/gi, "[redacted]");
			diagnostics.push([kind, text.slice(0, 320)]);
			if (diagnostics.length > 40) diagnostics.shift();
		};
		page.on("requestfailed", (request) =>
			note("requestfailed", [
				new URL(request.url()).pathname,
				request.failure()?.errorText,
			]),
		);
		page.on("worker", (worker) =>
			note("worker", new URL(worker.url()).pathname),
		);
		page.on("pageerror", (error) => note("pageerror", error.message));
		page.on("console", (message) => {
			if (["warning", "error"].includes(message.type()))
				note(message.type(), message.text());
		});
		page.on("response", (response) => {
			const path = new URL(response.url()).pathname;
			if (
				path.includes("pdf.worker") ||
				path.endsWith("/pdf") ||
				response.status() >= 400
			)
				note("HTTP", [
					path,
					response.status(),
					response.headers()["content-type"],
				]);
		});
		page.on("pageerror", (e) => errors.push(e.message));
		page.on("console", (msg) => {
			if (/Content Security Policy|violates the following/i.test(msg.text()))
				errors.push(msg.text());
		});
		page.on("response", (r) => {
			if (r.status() >= 500) errors.push(new URL(r.url()).pathname);
		});
		for (const path of [
			"/triage",
			"/backfill",
			"/library",
			"/pulse",
			"/venues",
			"/insights",
			"/settings",
			"/missing-page",
		]) {
			const response = await page.goto(base + path);
			assert.equal(
				response.status(),
				path === "/missing-page" ? 404 : 200,
				path,
			);
			assert.equal(
				await page.locator("html").getAttribute("data-theme"),
				"dark",
			);
			if (path === "/library")
				assert(
					await page
						.locator('img[src="/icon.svg"]')
						.first()
						.evaluate((img) => img.naturalWidth > 0),
				);
			if (path === "/settings") {
				await page.locator('[data-settings-tab="models"]').click();
				await page.locator("[data-connection-details] > summary").click();
				await page.locator("[data-desktop-settings]").waitFor();
				await page
					.locator(
						'[data-desktop-settings] [data-desktop-mode-switcher="true"][role="group"][aria-label]',
					)
					.waitFor();
			}
		}
		const fixture = buildFixturePdf([
			"A synthetic paper for desktop regression testing. ".repeat(20),
		]);
		const uploadStarted = performance.now();
		const upload = await ctx.request.post(`${base}/api/papers/import`, {
			// Allow the engine to report its own startup or parsing deadline.
			timeout: 90_000,
			multipart: {
				title: "Desktop fixture",
				file: {
					name: "example.pdf",
					mimeType: "application/pdf",
					buffer: fixture,
				},
			},
		});
		const elapsed = Math.round(performance.now() - uploadStarted);
		assert.equal(
			upload.status(),
			201,
			`PDF upload (${elapsed} ms): ${await upload.text()}`,
		);
		const { paper } = await upload.json();
		const probeSession = await ctx.request.head(`${base}/api/collections`);
		const session = probeSession.headers()["x-library-session"];
		assert(session);
		const headers = { "X-Library-Session": session };
		const clips = `${base}/api/papers/${paper.id}/highlights`;
		const image = readFileSync(
			join(engine, "extensions/folio-connector/icons/folio-32.png"),
		);
		const created = await ctx.request.post(`${clips}/area`, {
			headers,
			multipart: {
				attachment: `${paper.id}:${paper.metadata.pdfVersion}:${paper.metadata.pdfSha256}`,
				page: "1",
				rects: JSON.stringify([{ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }]),
				image: { name: "clip.png", mimeType: "image/png", buffer: image },
			},
		});
		assert.equal(created.status(), 201, await created.text());
		const clip = await created.json();
		const imagePath = `${clips}/${clip.id}/image`;
		assert.equal((await ctx.request.get(imagePath)).status(), 403);
		const bytes = await ctx.request.get(imagePath, { headers });
		assert.equal(bytes.status(), 200);
		const mime = bytes.headers()["content-type"];
		assert.match(mime, /^image\/(png|webp)$/);
		if (mime === "image/png") assert.deepEqual(await bytes.body(), image);
		const gallery = await ctx.request.get(
			`${base}/api/gallery/clips?paperId=${paper.id}`,
			{ headers },
		);
		assert.equal(gallery.status(), 200);
		const [item] = (await gallery.json()).items;
		assert.equal(item.id, clip.id);
		assert.equal(item.mimeType, mime);
		const dimensions = await page.evaluate(async (url) => {
			const img = new Image();
			img.src = url;
			await img.decode();
			return [img.naturalWidth, img.naturalHeight];
		}, item.imageUrl);
		assert.deepEqual(dimensions, [32, 32]);
		assert.equal(
			(await ctx.request.get(`${clips}/missing/image`, { headers })).status(),
			404,
		);
		const pdfPath = `/api/papers/${paper.id}/pdf`;
		const probe = await ctx.request.get(base + pdfPath, {
			headers: { Range: "bytes=0-7" },
		});
		assert.equal(probe.status(), 206, "Standalone PDF range request failed");
		assert.equal((await probe.body()).subarray(0, 5).toString(), "%PDF-");
		try {
			const [pdf] = await Promise.all([
				page.waitForResponse((r) => new URL(r.url()).pathname === pdfPath, {
					timeout: 20000,
				}),
				page.goto(`${base}/reader/${paper.id}`, {
					waitUntil: "domcontentloaded",
				}),
			]);
			assert(pdf.ok(), "Reader failed to fetch PDF");
			const first = page.locator('[data-pdf-page="1"]');
			await first
				.locator("canvas")
				.first()
				.waitFor({ state: "visible", timeout: 45000 });
			await first
				.locator("span")
				.first()
				.waitFor({ state: "visible", timeout: 15000 });
			assert.deepEqual(errors, []);
		} catch (error) {
			console.error("Standalone PDF diagnostics", JSON.stringify(diagnostics));
			throw error;
		}
		console.log(
			"Standalone Chromium: dark mode, 7 routes, icon, clips, missing image, 404, PDF import and worker passed",
		);
	} finally {
		await browser.close();
	}
}
