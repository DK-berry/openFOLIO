// Runs before standalone server.js. Keep the control channel off TCP.
const http = require("node:http");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const control = new EventEmitter();
// Limit raw bytes before decoding. Drop an oversized frame through its newline.
const frameBuffer = Buffer.alloc(512 * 1024);
let length = 0;
let oversized = false;
let initialized = false;
function invalidFrame() {
	if (!initialized) process.exit(1);
	for (const reply of requests.values()) reply({ kind: "error" });
	for (const reply of pending.values()) reply(false);
	pending.clear();
}
process.stdin.on("data", (chunk) => {
	let start = 0;
	while (start < chunk.length) {
		const end = chunk.indexOf(10, start);
		const stop = end < 0 ? chunk.length : end;
		const size = stop - start;
		if (length + size > (initialized ? frameBuffer.length : 128 * 1024))
			oversized = true;
		if (!oversized) {
			chunk.copy(frameBuffer, length, start, stop);
			length += size;
		}
		if (end < 0) break;
		let frame;
		if (!oversized) {
			try {
				frame = JSON.parse(
					new TextDecoder("utf-8", { fatal: true }).decode(
						frameBuffer.subarray(0, length),
					),
				);
			} catch {
				frame = null;
			}
		}
		frameBuffer.fill(0, 0, length);
		length = 0;
		oversized = false;
		start = end + 1;
		if (frame && typeof frame === "object" && !Array.isArray(frame))
			control.emit("frame", frame);
		else invalidFrame();
	}
});
process.stdin.on("end", () => control.emit("close"));
process.stdin.on("error", () => control.emit("close"));
// Reserve the parent pipe before loading any dependencies. Ordinary logs are
// discarded. Rust consumes only framed control messages on this pipe.
const writeControl = process.stdout.write.bind(process.stdout);
process.stdout.write = () => true;
process.stderr.write = () => true;
const send = (msg) => {
	const json = JSON.stringify(msg);
	if (Buffer.byteLength(json) >= 8192) {
		requests.get(msg.seq)?.({ kind: "error" });
		pending.get(msg.seq)?.(false);
		pending.delete(msg.seq);
		return;
	}
	writeControl(`OF:${json}\n`);
};
const pending = new Map();
const requests = new Map();
const uiLocale = (state) => {
	if (
		!state ||
		!["zh-CN", "en-US"].includes(state.locale) ||
		(state.preference !== "system" && state.preference !== state.locale)
	)
		return;
	return Object.freeze({ preference: state.preference, locale: state.locale });
};
let currentLocale;
function native(op, args = {}, onProgress = (_data) => {}) {
	const isLocale = op === "set_ui_locale" || op === "get_ui_locale";
	return new Promise((resolve, reject) => {
		const id = ++seq;
		const timer = setTimeout(
			() => {
				requests.delete(id);
				reject(Error("native request timeout"));
			},
			isLocale ? 10000 : 610000,
		);
		requests.set(id, ({ kind, payload }) => {
			if (kind === "progress") {
				onProgress(payload);
				return;
			}
			clearTimeout(timer);
			requests.delete(id);
			if (kind === "result" && isLocale) {
				const state = uiLocale(payload);
				if (!state) return reject(Error("invalid locale state"));
				currentLocale = state;
				resolve(state);
			} else if (kind === "result") resolve(payload);
			else {
				const code =
					payload?.code === "UPDATE_INTEGRITY" ||
					payload?.code === "UPDATE_NEXT_GENERATION"
						? payload.code
						: null;
				const err = /** @type {Error & { code?: string }} */ (
					Error(code ?? "native operation failed")
				);
				if (code) err.code = code;
				reject(err);
			}
		});
		send({ ...args, v: 2, seq: id, op });
	});
}
let seq = 0;
function persist(id, value) {
	return new Promise((resolve, reject) => {
		const n = ++seq;
		const timer = setTimeout(() => {
			pending.delete(n);
			reject(Error("vault timeout"));
		}, 30000);
		pending.set(n, (ok) => {
			clearTimeout(timer);
			if (ok) resolve();
			else reject(Error("vault unavailable"));
		});
		send({ op: "vault", seq: n, id, value });
	});
}
let closing = false;
let inflight = 0;
let idle;
function shutdown(ack) {
	if (closing) return;
	closing = true;
	// Stop admission immediately. The shell also has an independent deadline
	// in case synchronous work prevents this timer from running.
	setTimeout(() => process.exit(1), 4500).unref();
	const requests = new Promise((resolve) => {
		idle = () => resolve(undefined);
		if (!inflight) idle();
	});
	const drained = globalThis.openfolioDrain?.(requests) ?? requests;
	drained.then(
		() => {
			if (!ack) process.exit(0);
			writeControl('OF:{"v":2,"op":"drained"}\n', () => process.exit(0));
		},
		() => process.exit(1),
	);
}
function recordNative(timing) {
	if (!timing) return;
	const { event, bucket } = timing;
	if (
		!["native-spawn", "native-healthy", "native-ready"].includes(event) ||
		!Number.isInteger(bucket) ||
		bucket < 0 ||
		bucket > 6
	)
		return;
	globalThis.openfolioDiagnostics ??= [];
	const ring = globalThis.openfolioDiagnostics;
	ring.push({ event, bucket });
	if (ring.length > 256) ring.splice(0, ring.length - 256);
}
control.on("close", () => shutdown(false));
control.once("frame", (frame) => {
	let { OPENFOLIO_SESSION_TOKEN: token, keys } = frame;
	initialized = true;
	recordNative(frame.timing);
	if (
		!/^[a-f0-9]{64}$/.test(token) ||
		process.env.HOSTNAME !== "127.0.0.1" ||
		!Number(process.env.PORT) ||
		+process.env.PORT === 3210
	)
		process.exit(1);
	// Next can bind its socket before instrumentation has finished copying.
	// Only start the shell's health timeout after both events.
	let listening = false;
	let prepared = false;
	let activated = false;
	let commit;
	const report = (op) =>
		send({
			op,
			pid: process.pid,
			proxy: process.env.HTTPS_PROXY || null,
		});
	const ready = (activate) => {
		commit = activate;
		prepared = true;
		if (listening) report("listening");
	};
	control.on("frame", (frame) => {
		if (frame.v === 2) {
			if (frame.kind === "drain") return shutdown(true);
			if (frame.kind === "timing") return recordNative(frame.timing);
			if (frame.kind === "healthy" && commit) {
				recordNative(frame.timing);
				const activate = commit;
				commit = undefined;
				Promise.resolve()
					.then(activate)
					.then(() => {
						activated = true;
						report("activated");
					})
					.catch(() => process.exit(1));
			} else if (frame.kind === "resumed" && activated && !closing)
				/** @type {import("node:events").EventEmitter} */ (process).emit(
					"openfolio-resumed",
				);
			else requests.get(frame.seq)?.(frame);
			return;
		}
		const { seq, ok } = frame;
		pending.get(seq)?.(ok === true);
		pending.delete(seq);
	});
	const host = `127.0.0.1:${process.env.PORT}`;
	const origin = `http://${host}`;
	const session = `of_${process.env.PORT}=${crypto.randomBytes(32).toString("hex")}`;
	const connector = crypto.randomBytes(32).toString("hex");
	currentLocale =
		uiLocale(frame.uiLocale) ??
		Object.freeze({ preference: "system", locale: "zh-CN" });
	globalThis.openfolio = {
		keys,
		persist,
		connector,
		native,
		ready,
		get uiLocale() {
			return currentLocale;
		},
	};
	const emit = http.Server.prototype.emit;
	let launched = false;
	http.Server.prototype.emit = function (event, req, res, ...rest) {
		if (
			event === "error" &&
			!listening &&
			req &&
			typeof req === "object" &&
			"code" in req &&
			(req.code === "EADDRINUSE" || req.code === "EACCES")
		) {
			send({ op: "bind_error", code: req.code });
		}
		const address = event === "listening" ? this.address() : null;
		if (
			address &&
			typeof address !== "string" &&
			address.port === Number(process.env.PORT)
		) {
			listening = true;
			if (prepared) report("listening");
		}
		if (event === "upgrade" || event === "connect") {
			res.destroy();
			return true;
		}
		if (event !== "request") return emit.call(this, event, req, res, ...rest);
		if (closing) {
			res.writeHead(503, { Connection: "close" });
			res.end();
			return true;
		}
		inflight++;
		res.once("close", () => {
			if (--inflight === 0) idle?.();
		});
		if (process.env.OPENFOLIO_SMOKE) {
			res.once("finish", () => {
				if (
					req.method === "GET" &&
					/^\/api\/(?:backfill\/status|memory|models\/routing|tasks|automations|desktop\/(?:update\/status|import\/copies))$/.test(
						req.url,
					)
				) {
					fs.appendFileSync(
						path.join(process.env.OPENFOLIO_ORIGINAL_ROOT, "checks.txt"),
						`${req.url} ${res.statusCode}\n`,
					);
				}
				if (res.statusCode >= 500)
					fs.appendFileSync(
						path.join(process.env.OPENFOLIO_ORIGINAL_ROOT, "failures.txt"),
						`${String(res.statusCode)}\n`,
					);
			});
		}
		const h = req.headers;
		const reject = () => {
			res.writeHead(401, { "Cache-Control": "no-store" });
			res.end();
			return true;
		};
		if (h.host !== host || !req.url.startsWith("/") || req.url.startsWith("//"))
			return reject();
		if (
			!activated &&
			!(prepared && req.url === "/api/health" && req.method === "GET")
		)
			return reject();
		const extension =
			/^(chrome-extension|extension):\/\/[a-z0-9_-]+$/i.test(h.origin || "") &&
			[
				"/api/connector/import",
				"/api/connector/health",
				"/api/publishers/downloads",
			].includes(req.url);
		if (extension) {
			const expected = req.url === "/api/connector/health" ? "GET" : "POST";
			if (
				(req.method === "OPTIONS"
					? h["access-control-request-method"]
					: req.method) !== expected
			)
				return reject();
			if (req.method !== "OPTIONS" || !h["access-control-request-method"]) {
				if (h["x-folio-connector"] !== connector) return reject();
			}
			for (const name in h)
				if (
					![
						"host",
						"content-length",
						"content-type",
						"transfer-encoding",
						"origin",
						"access-control-request-method",
						"access-control-request-headers",
					].includes(name)
				)
					delete h[name];
		} else {
			if (h.origin && h.origin !== origin) return reject();
			if (
				/^\/api\/desktop\/(?:import|update)\//.test(req.url) &&
				req.method !== "GET" &&
				h.origin !== origin
			)
				return reject();
			const bearer = !launched && h.authorization === `Bearer ${token}`;
			if (!launched && req.url === "/_launch" && req.method === "GET") {
				res.writeHead(200, {
					"Content-Type": "text/html;charset=utf-8",
					"Cache-Control": "no-store",
					"Content-Security-Policy":
						"default-src 'self'; frame-ancestors 'none'",
				});
				res.end(
					`<!doctype html><html lang="${currentLocale.locale === "en-US" ? "en" : "zh-CN"}"><title>openFOLIO</title></html>`,
				);
				return true;
			}
			if (
				!launched &&
				req.url === "/_session" &&
				req.method === "POST" &&
				bearer
			) {
				launched = true;
				token = "";
				res.writeHead(204, {
					"Set-Cookie": `${session}; Path=/; HttpOnly; SameSite=Strict`,
					"Cache-Control": "no-store",
				});
				res.end();
				return true;
			}
			if (req.url === "/_session") return reject();
			if (
				!(bearer && req.url === "/api/health" && req.method === "GET") &&
				(!h.cookie?.split(/;\s*/).includes(session) ||
					["cross-site", "same-site"].includes(h["sec-fetch-site"]))
			)
				return reject();
			delete h.cookie;
			delete h.authorization;
			res.setHeader("Referrer-Policy", "no-referrer");
			const nonce = crypto.randomBytes(24).toString("base64");
			const policy = `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' https: data: blob:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; connect-src 'self' blob:; worker-src 'self' blob:`;
			h["content-security-policy"] = policy;
			h["x-nonce"] = nonce;
			res.setHeader("Content-Security-Policy", policy);
			if (
				process.env.OPENFOLIO_SMOKE &&
				req.url === "/_smoke" &&
				req.method === "POST"
			) {
				const route = h["x-page"];
				if (
					![
						"/triage",
						"/backfill",
						"/library",
						"/pulse",
						"/venues",
						"/insights",
						"/settings",
					].includes(route)
				)
					return reject();
				fs.appendFileSync(
					path.join(process.env.OPENFOLIO_ORIGINAL_ROOT, "pages.txt"),
					`${route}\n`,
				);
				res.end();
				if (route === "/settings") send({ op: "done" });
				return true;
			}
		}
		return emit.call(this, event, req, res, ...rest);
	};
	require(path.join(__dirname, "server.js"));
});
