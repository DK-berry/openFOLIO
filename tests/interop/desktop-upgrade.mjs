// Execute historical releases and the pinned 0.18 release in fresh, offline processes.
import assert from "node:assert/strict";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const self = fileURLToPath(import.meta.url);
const checkout = resolve(dirname(self), "../..");
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const id = "offline-paper";
const phase = process.argv[2];
const revisions = {
  "v0.13.0": "23db8e35ba98fbf4635f556a043cb665cc786f81",
  "v0.14.0": "fbbf1c2593e59ae4ec1c4ea7a1e511685077c4f6",
  "v0.15.0": "645cf9177fd56ef4bdbcd7719180ffc8b26313f2",
  "v0.16.0": "1297bbcc187b9fb8216f5a26dbc0475871ce8754",
  "v0.17.0": "5b583cb8192f087556221a52abbde794cc8920de",
  "v0.18.0": "0c496dbb859c0b648e3636d39d439a6a3eb2a203",
};
const priorRows = {
  "v0.10": 11, "v0.11": 12, "v0.12": 13, "v0.13": 14,
  "v0.14": 15, "v0.15": 16, "v0.16": 17, "v0.17": 18, "v0.18": 19,
};

async function engineProbe(engine, original, home, mode) {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  const token = randomBytes(32).toString("hex");
  const versions = join(original, "v0.19");
  const current = join(versions, "entry", "current");
  const generation = existsSync(current)
    ? readFileSync(current, "utf8")
    : randomBytes(16).toString("hex");
  const library = join(versions, generation);
  const node = join(engine, process.platform === "win32" ? "node.exe" : "node");
  const child = spawn(
    node,
    ["--import", pathToFileURL(join(dirname(self), "offline.mjs")).href, "boot.cjs"],
    {
      cwd: engine,
      stdio: ["pipe", "pipe", "inherit"],
      env: {
        SystemRoot: process.env.SystemRoot,
        HOME: home,
        APPDATA: home,
        USERPROFILE: home,
        LOCALAPPDATA: home,
        TMPDIR: home,
        TEMP: home,
        TMP: home,
        OPENFOLIO_SMOKE: "1",
        FOLIO_DISABLE_SCHEDULERS: "1",
        FOLIO_ENABLE_SCHEDULES: "0",
        FOLIO_DISABLE_LLM: "1",
        HOSTNAME: "127.0.0.1",
        PORT: String(port),
        OPENFOLIO_ORIGINAL_ROOT: original,
        OPENFOLIO_LIBRARY_ROOT: library,
        FOLIO_DATA_DIR: library,
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  );
  const closed = once(child, "close");
  const timeout = setTimeout(() => child.kill("SIGKILL"), 20000);
  const origin = "http://127.0.0.1:" + port;
  const headers = { authorization: "Bearer " + token };
  const login = () => fetch(origin + "/_session", { method: "POST", headers });
  const send = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  try {
    send({ OPENFOLIO_SESSION_TOKEN: token, keys: {} });
    for await (const line of createInterface({ input: child.stdout })) {
      const { op } = JSON.parse(line.slice(3));
      if (op === "listening") {
        assert.equal((await login()).status, 401);
        assert.equal((await fetch(origin + "/api/health", { headers })).status, 200);
        assert.notEqual(mode, "blocked");
        if (mode === "cancel") {
          assert(!existsSync(current));
          return;
        }
        send({ v: 2, kind: "healthy" });
      } else if (op === "activated") {
        assert.equal(readFileSync(current, "utf8"), generation);
        const response = await login();
        assert.equal(response.status, 204);
        const cookie = response.headers.get("set-cookie").split(";")[0];
        const papers = await fetch(origin + "/api/papers", { headers: { cookie } });
        assert.equal(papers.status, 200);
        assert.deepEqual(
          (await papers.json()).map((paper) => paper.id),
          [id],
        );
        const qa = await fetch(origin + "/api/papers/" + id + "/qa", {
          headers: { cookie },
        });
        assert.equal((await qa.json()).turns.length, mode === "restart" ? 2 : 1);
        return;
      }
    }
    assert.equal(mode, "blocked", "Sidecar closed before completing startup");
  } finally {
    child.stdin.end();
    const [code] = await closed;
    clearTimeout(timeout);
    assert.equal(code, mode === "blocked" ? 1 : 0);
  }
}

if (!phase) {
  // Keep the extracted tag outside the current TypeScript project's inputs.
  const sandbox = join(checkout, "desktop", "reports");
  mkdirSync(sandbox, { recursive: true });
  const tmp = realpathSync(mkdtempSync(join(sandbox, "upgrade-")));
  try {
    const release = join(tmp, "tag");
    const base = join(tmp, "original");
    const restored = "restored-" + randomUUID();
    const old = join(base, restored);
    const current = join(base, "v0.19", "entry", "current");
    const home = join(tmp, "home");
    for (const path of [home, old, release]) mkdirSync(path, { recursive: true });
    writeFileSync(join(base, "active-library"), restored);
    const previous = new Map(Object.keys(priorRows).map((version) => {
      const folder = join(tmp, "tag-" + version);
      mkdirSync(folder);
      return [version, folder];
    }));
    for (const [tag, destination] of [
      ["v0.9.0", release],
      ...Array.from(previous, ([version, folder]) => [version + ".0", folder]),
    ]) {
      const archive = execFileSync(
        "git",
        [
          "archive",
          revisions[tag] ?? tag,
          "src",
          "data/presets",
          "drizzle",
          "desktop/catalog.json",
          "scripts/register-source.mjs",
          "package.json",
        ],
        { cwd: checkout, maxBuffer: 32 * 1024 * 1024 },
      );
      execFileSync("tar", ["-xf", "-", "-C", destination], { input: archive });
    }

    function run(step, crash = false, pair) {
      const partial = ["conflict", "blocked"].includes(step);
      const original = pair ?? (partial ? join(tmp, "partial") : base);
      const legacy = ["seed", "rollback", "confirm", "unsafe", "conflict"].includes(step);
      const prior = step.startsWith("prior-");
      const version = prior ? basename(dirname(pair)).slice(5) : "v0.19";
      const cwd = legacy ? release : prior ? previous.get(version) : checkout;
      const versions = join(original, version);
      const selector = join(versions, "entry", "current");
      const generation = existsSync(selector)
        ? readFileSync(selector, "utf8")
        : randomBytes(16).toString("hex");
      const root = legacy ? original : join(versions, generation);
      const selected = ["next-library", "active-library"].find((name) =>
        existsSync(join(root, name)),
      );
      const active = selected ? readFileSync(join(root, selected), "utf8") : "base";
      const data = pair
        ? active === "base"
          ? root
          : join(root, active)
        : step === "conflict"
          ? original
          : step === "unsafe"
            ? join(tmp, "unsafe")
            : legacy
              ? join(base, readFileSync(join(base, "active-library"), "utf8"))
              : root;
      const result = spawnSync(
        process.execPath,
        [
          "--disable-warning=ExperimentalWarning",
          "--import",
          pathToFileURL(join(dirname(self), "offline.mjs")).href,
          "--import",
          "./scripts/register-source.mjs",
          self,
          step,
        ],
        {
          cwd,
          stdio: "inherit",
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            HOME: home,
            USERPROFILE: home,
            APPDATA: home,
            LOCALAPPDATA: home,
            TMPDIR: home,
            TMP: home,
            TEMP: home,
            FOLIO_DISABLE_LLM: "1",
            FOLIO_DISABLE_SCHEDULERS: "1",
            FOLIO_ENABLE_SCHEDULES: "0",
            FOLIO_DOWNLOADS_DIR: join(home, "downloads"),
            FOLIO_CLOUD_STORAGE_DIR: join(home, "cloud"),
            OPENFOLIO_PROBE_DIR: tmp,
            OPENFOLIO_ORIGINAL_ROOT: legacy ? undefined : original,
            OPENFOLIO_LIBRARY_ROOT: root,
            FOLIO_DATA_DIR: data,
          },
        },
      );
      if (result.error) throw result.error;
      if (crash)
        assert(
          result.signal === "SIGKILL" ||
            (process.platform === "win32" && result.status === 1),
        );
      else assert.equal(result.status, 0, step);
      return root;
    }

    const engine = process.env.OPENFOLIO_TEST_ENGINE;
    const probe = join(tmp, "apfs-clone");
    if (process.platform === "darwin")
      execFileSync("xcrun", ["clang", join(dirname(self), "apfs-clone.c"), "-o", probe]);
    for (const [version, choice] of Array.from(previous.keys()).flatMap((version) => [
      [version, "base"], [version, "restored"],
    ])) {
      const pair = join(tmp, "pair-" + version, choice);
      mkdirSync(pair, { recursive: true });
      const prior = run("prior-" + choice, false, pair);
      if (choice === "restored") run("prior-activate", false, pair);
      const tree = join(pair, version);
      const fingerprint = () =>
        readdirSync(tree, { withFileTypes: true, recursive: true })
          .map((file) => {
            const path = join(file.parentPath, file.name);
            return [path, file.isFile() ? digest(path) : ""];
          })
          .sort();
      const selected = readFileSync(join(prior, "active-library"), "utf8");
      const active = selected === "base" ? prior : join(prior, selected);
      const attachment = "pdfs/independence.pdf";
      mkdirSync(join(active, "pdfs"), { recursive: true });
      writeFileSync(join(active, attachment), randomBytes(4 << 20));
      const before = fingerprint();
      const upgraded = run("pair-copy", false, pair);
      const from = join(active, attachment), to = join(upgraded, attachment);
      assert.equal(digest(to), digest(from));
      assert.equal(statSync(to).nlink, 1);
      assert.equal(statSync(from).nlink, 1);
      assert.notEqual(statSync(to).ino, statSync(from).ino);
      if (process.platform === "darwin")
        execFileSync(probe, [from, to], { stdio: "inherit" });
      writeFileSync(to, "independent edit");
      assert.notEqual(digest(to), digest(from));
      assert.deepEqual(fingerprint(), before);
      assert.equal(run("prior-edit", false, pair), prior);
      const edited = fingerprint();
      assert.equal(run("pair-confirm", false, pair), upgraded);
      assert.deepEqual(fingerprint(), edited);
      assert.equal(run("prior-confirm", false, pair), prior);
      if (["v0.17", "v0.18"].includes(version) && choice === "base") {
        // Negative control: each older engine must refuse to open a copied v0.19 DB.
        const rejectedDir = join(tmp, version + "-rejects-v019");
        mkdirSync(rejectedDir, { recursive: true });
        copyFileSync(join(upgraded, "app.db"), join(rejectedDir, "app.db"));
        const probeReject = spawnSync(
          process.execPath,
          [
            "--disable-warning=ExperimentalWarning",
            "--import",
            pathToFileURL(join(dirname(self), "offline.mjs")).href,
            "--import",
            "./scripts/register-source.mjs",
            "-e",
            `import("./src/server/db/index.ts").then(({ openRepository }) => {
               try {
                 openRepository(process.env.REJECT_DB).close();
                 process.exitCode = 1;
               } catch (error) {
                 if (!/Open this library with the desktop upgrade/.test(error.message)) throw error;
               }
             });`,
          ],
          {
            cwd: previous.get(version),
            stdio: "inherit",
            env: {
              ...process.env,
              HOME: home,
              TMPDIR: home,
              FOLIO_DATA_DIR: rejectedDir,
              REJECT_DB: join(rejectedDir, "app.db"),
            },
          },
        );
        assert.equal(probeReject.status, 0, version + " must refuse to open v0.19 DB");
        assert.equal(digest(join(rejectedDir, "app.db")), digest(join(upgraded, "app.db")));
        console.log("PASS " + version + " refused the v0.19 copy without changing it.");
      }
      console.log(
        `PASS ${version}.0 ${choice} → 0.19 → ${version}.0. Independent edits and intact selectors.`,
      );
    }
    const partial = run("conflict");
    const hash = digest(join(partial, "app.db"));
    run("blocked");
    if (engine) await engineProbe(resolve(engine), partial, home, "blocked");
    assert.equal(digest(join(partial, "app.db")), hash);
    assert(!existsSync(join(partial, "v0.19", "entry")));
    console.log(
      "PASS v0.9.0 recent_reading conflict. Original bytes unchanged, no entry.",
    );

    writeFileSync(join(old, "app.db"), "", { flag: "wx" });
    run("seed", true);
    const files = [
      "app.db",
      "app.db-wal",
      "app.db-shm",
      "pdfs/doc.pdf",
      "parsed/doc.json",
      "clips/doc.png",
    ];
    const fingerprint = () => files.map((path) => digest(join(old, path)));
    const before = fingerprint();
    assert(statSync(join(old, "app.db-wal")).size > 32);
    if (engine) await engineProbe(resolve(engine), base, home, "cancel");
    run("crash", true);
    assert(!existsSync(current));
    assert.deepEqual(fingerprint(), before);
    if (engine) await engineProbe(resolve(engine), base, home, "publish");
    const next = run("upgrade");
    assert.deepEqual(fingerprint(), before);
    assert.equal(readFileSync(join(base, "active-library"), "utf8"), restored);
    assert.equal(readFileSync(current, "utf8"), next.split(/[\\/]/).at(-1));
    for (const file of files.slice(3)) {
      assert.equal(digest(join(next, file)), digest(join(old, file)));
      assert.notEqual(statSync(join(next, file)).ino, statSync(join(old, file)).ino);
    }
    // Negative control only. Never point the old engine at the live new copy.
    mkdirSync(join(tmp, "unsafe"));
    copyFileSync(join(next, "app.db"), join(tmp, "unsafe", "app.db"));
    run("unsafe");
    run("rollback");
    assert.equal(run("restart"), next);
    if (engine) await engineProbe(resolve(engine), base, home, "restart");
    writeFileSync(join(next, "pdfs/doc.pdf"), "%PDF-1.7 replacement");
    rmSync(join(next, "clips/doc.png"));
    writeFileSync(join(next, "parsed/added"), "independent");
    run("confirm");
    assert.deepEqual(fingerprintAfterRollback(), before.slice(3));
    function fingerprintAfterRollback() {
      return files.slice(3).map((path) => digest(join(old, path)));
    }
    assert(!existsSync(join(old, "parsed/added")));
    console.log(
      "PASS 0.9.0 → upgrade crash → retry → 0.9.0 → restart. Separate notes, QA and attachments.",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
} else {
  const load = (path) => import(pathToFileURL(resolve(path)).href);
  const data = process.env.FOLIO_DATA_DIR;
  assert(
    process.env.OPENFOLIO_PROBE_DIR && data.startsWith(process.env.OPENFOLIO_PROBE_DIR),
  );
  async function api(route, method = "GET", body) {
    const handler = await load("src/app/api/papers/[id]/" + route + "/route.ts");
    const res = await handler[method](
      new Request("http://localhost/api/papers/" + id + "/" + route, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id }) },
    );
    return {
      status: res.status,
      scope: res.headers.get("x-note-library"),
      data: await res.json(),
    };
  }
  const question = () => api("qa", "POST", { useLlm: false, question: "Second page?" });
  const write = (markdown, expectedRevision, libraryScope) =>
    api("notes", "PUT", { title: "Fixture", markdown, expectedRevision, libraryScope });
  let repo;
  if (process.env.OPENFOLIO_ORIGINAL_ROOT) {
    const { prepareDesktopLibrary } = await load("src/server/db/desktop-library.ts");
    if (phase === "blocked") {
      await assert.rejects(prepareDesktopLibrary(), /recent_reading/);
      process.exit(0);
    }
    const session = await prepareDesktopLibrary();
    repo = globalThis.folioRepository = session.repo;
    if (phase === "crash") process.kill(process.pid, "SIGKILL");
    (await load("src/server/seed/bootstrap.ts")).bootstrapWorkspace(repo);
    const health = await (await load("src/app/api/health/route.ts")).GET();
    assert.equal(health.status, 200);
    await session.activate();
  } else {
    repo = (await load("src/server/db/index.ts")).repository();
  }
  const db = repo.client;
  if (phase.startsWith("prior-") || phase.startsWith("pair-")) {
    const source = process.env.OPENFOLIO_ORIGINAL_ROOT;
    const choice = basename(source);
    const priorVersion = basename(dirname(source)).slice(5);
    const journalRows = db.prepare("SELECT count(*) FROM __drizzle_migrations").pluck().get();
    assert.equal(journalRows, phase.startsWith("pair-") ? 20 : priorRows[priorVersion]);
    const profile = () =>
      db.prepare("SELECT markdown FROM research_profile").pluck().get();
    const update = (text) =>
      db.prepare("UPDATE research_profile SET markdown=?").run(text);
    if (phase === "prior-restored" || phase === "prior-base") {
      update("base");
      if (choice === "restored") {
        const path = join(process.env.OPENFOLIO_PROBE_DIR, "prior-import-" + priorVersion);
        const fixture = (await load("src/server/db/index.ts")).openRepository(
          join(path, "app.db"),
        );
        fixture.client.exec("UPDATE research_profile SET markdown='restored'");
        fixture.close();
        const { stage, activate } = await load("src/server/import-legacy/index.ts");
        const { runId } = await stage(path, data);
        await activate(data, runId);
      }
    } else if (phase === "prior-confirm") assert.equal(profile(), "rollback");
    else if (phase === "pair-confirm") assert.equal(profile(), "independent");
    else {
      assert.equal(profile(), choice);
      if (phase === "prior-edit") update("rollback");
      if (phase === "pair-copy") {
        assert.equal(
          db.prepare("SELECT generation FROM engine_generation").pluck().get(),
          "v0.19",
        );
        update("independent");
      }
    }
    if (priorRows[priorVersion] >= 12) {
      const clip = "clips/" + id + "/10000000-0000-4000-8000-000000000000.png";
      const pdf = join(data, "pdfs/doc.pdf");
      if (phase === "prior-base" || phase === "prior-activate") {
        const { buildFixturePdf } = await load(join(checkout, "tests/fixtures/reader-pdf.ts"));
        mkdirSync(dirname(pdf), { recursive: true });
        mkdirSync(dirname(join(data, clip)), { recursive: true });
        writeFileSync(pdf, buildFixturePdf(["First page.", "Original second page."]));
        writeFileSync(join(data, clip), Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ));
        db.prepare(`INSERT INTO papers(id,unique_key,title,external_url,pdf_status,pdf_path,metadata_json,created_at,updated_at)
          VALUES(?,'title:fixture','Fixture','https://example.org','ready',?,?,'','')`)
          .run(id, pdf, JSON.stringify({ pdfSha256: digest(pdf), pdfVersion: 1, pageCount: 2 }));
        db.prepare(`INSERT INTO highlights(id,paper_id,page,rects_json,text,color,created_at,updated_at,kind,image_path)
          VALUES('area',?,2,'[]','area','#fff','','','area',?)`).run(id, clip);
        if (priorRows[priorVersion] >= 13)
          db.exec(`INSERT INTO figure_clip_meta(highlight_id,clip_type,caption_zh,updated_at)
                   VALUES('area','chart','offline caption','')`);
        const { editDesk, snapshot } = await load("src/server/db/desk.ts");
        await editDesk(repo, snapshot(repo).revision, {
          action: "add", source: { paperId: id, anchor: { version: digest(pdf), page: 2 } },
        });
        db.exec(`INSERT INTO watch_bindings(id,name,source_type,source_id,scope_digest,schedule,last_checked_at,delta_json)
          VALUES('watch','Fixture','direction','sample','scope','daily','','{}')`);
        if (priorVersion === "v0.18") {
          db.exec(`INSERT INTO radar_items(id,unique_key,title,external_url,triage_status,fetched_at)
            VALUES('saved','title:fixture','Fixture','https://example.org','saved','')`);
          db.prepare("UPDATE papers SET radar_item_id='saved' WHERE id=?").run(id);
          const { scope } = await api("notes");
          assert.equal((await write("retained note", 0, scope)).status, 200);
          const { recordInterestSignal } = await load("src/server/interests/store.ts");
          assert.equal(recordInterestSignal(repo, {
            signalKind: "figure_zoom", paperId: id, attachment: id + ":1:" + digest(pdf),
            page: 2, anchorId: "area", kind: "figure", sourceSurface: "reader",
            hintText: "diffusion model architecture",
          }).recorded, true);
          db.exec("UPDATE interest_settings SET learning_paused=1");
          const { createTask } = await load("src/server/research/tasks.ts");
          const task = createTask(repo, { kind: "reading", paperId: id, title: "Retained task" });
          db.prepare("INSERT INTO reading_plans_v2 VALUES(?,?,?,?,?,?)")
            .run(scope, "plan", 1, "delivered", '{"quote":"fixture"}', "digest");
          db.prepare("INSERT INTO reading_plan_requests_v2 VALUES(?,?,?,?,?,?)")
            .run(scope, "request", "plan", 1, "digest", "submit");
          const { recordDelivery } = await load("src/server/research/assistant/plan-store.ts");
          db.transaction(() => recordDelivery(db, scope, "plan", "request", [
            { rowId: "row", paperId: id, taskId: task.id, action: "create" },
          ], 1)).immediate();
        }
      }
      if (phase !== "prior-restored") {
        assert.equal(repo.getPaper(id).pdfPath, pdf);
        const { snapshot } = await load("src/server/db/desk.ts");
        assert.equal(snapshot(repo).items[0].anchor?.page, 2);
        assert.equal(db.prepare("SELECT image_path FROM highlights").pluck().get(), clip);
        assert(existsSync(join(data, clip)));
        if (priorRows[priorVersion] >= 13)
          assert.equal(db.prepare("SELECT caption_zh FROM figure_clip_meta").pluck().get(), "offline caption");
        const upgraded = phase.startsWith("pair-");
        assert.equal(db.prepare("SELECT enabled FROM watch_bindings").pluck().get(), upgraded ? 0 : 1);
        if (priorVersion === "v0.18") {
          assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
          assert.deepEqual(db.pragma("foreign_key_check"), []);
          assert.equal((await api("notes")).data.note.markdown, "retained note");
          assert.equal(db.prepare(`SELECT r.triage_status FROM radar_items r
            JOIN papers p ON p.radar_item_id=r.id WHERE p.id=?`).pluck().get(id), "saved");
          assert.equal(db.prepare("SELECT learning_paused FROM interest_settings").pluck().get(), 1);
          assert.ok(db.prepare("SELECT 1 FROM interest_signals WHERE attachment_token=? AND page=2")
            .get(id + ":1:" + digest(pdf)));
          assert.deepEqual(db.prepare("SELECT title FROM research_tasks WHERE paper_id=? AND kind='reading'")
            .pluck().all(id), ["Retained task"]);
          // The old scope owns its source quotes and undo authority. Only delivered tasks travel.
          for (const table of ["reading_plans_v2", "reading_plan_rows_v2",
            "reading_plan_receipts_v2", "reading_plan_requests_v2"]) {
            assert.equal(db.prepare("SELECT count(*) FROM " + table).pluck().get(), upgraded ? 0 : 1);
          }
          if (upgraded) assert.equal(db.prepare("SELECT jobs_paused FROM workspace_state").pluck().get(), 1);
        }
        if (upgraded) {
          const { librarySession } = await load("src/server/library-session.ts");
          const { GET } = await load("src/app/api/gallery/clips/route.ts");
          const response = await GET(new Request("http://localhost/api/gallery/clips", {
            headers: { "X-Library-Session": librarySession },
          }));
          const { items } = await response.json();
          assert.equal(items[0].id, "area");
          assert.equal(items[0].page, 2);
          assert.equal(items[0].mimeType, "image/png");
        }
      }
    }
    repo.close();
    process.exit(0);
  }
  if (phase === "conflict") {
    db.exec("CREATE TABLE recent_reading(v TEXT)");
    repo.close();
    process.exit(0);
  }
  if (phase === "seed") {
    const { buildFixturePdf } = await load(
      join(checkout, "tests/fixtures/reader-pdf.ts"),
    );
    for (const name of ["pdfs", "parsed", "clips"]) mkdirSync(join(data, name));
    const pdf = join(data, "pdfs/doc.pdf"),
      parsed = join(data, "parsed/doc.json"),
      clip = join(data, "clips/doc.png");
    const pages = ["First page.", "Second page with offline evidence."];
    const now = new Date().toISOString();
    writeFileSync(pdf, buildFixturePdf(pages));
    writeFileSync(
      parsed,
      JSON.stringify({
        paperId: id,
        pageCount: 2,
        sha256: digest(pdf),
        parser: "builtin",
        extractedAt: now,
        pages: pages.map((text, i) => ({ page: i + 1, text })),
      }),
    );
    writeFileSync(
      clip,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    db.pragma("wal_autocheckpoint=0");
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.prepare(
      "INSERT INTO papers(id,unique_key,title,external_url,pdf_status,pdf_path,parsed_md_path,metadata_json,created_at,updated_at) VALUES(?,'title:fixture','Fixture','https://example.org','ready',?,?,?,?,?)",
    ).run(
      id,
      pdf,
      parsed,
      JSON.stringify({ pdfSha256: digest(pdf), pageCount: 2 }),
      now,
      now,
    );
    db.prepare(
      "INSERT INTO highlights(id,paper_id,page,rects_json,text,color,created_at,updated_at,kind,image_path) VALUES(?,?,2,'[]','area','#fff',?,?,'area',?)",
    ).run(randomUUID(), id, now, now, clip);
    db.prepare("INSERT INTO paper_reading_positions VALUES(?,?,?,?,?)").run(
      id,
      digest(pdf),
      2,
      0.5,
      now,
    );
    assert.equal((await write("original", 0)).status, 200);
    assert.equal((await question()).status, 200);
    const list = await load("src/app/api/papers/route.ts");
    const response = await list.GET(new Request("http://localhost/api/papers"));
    assert.equal(response.status, 200);
    assert.deepEqual(
      (await response.json()).map((paper) => paper.id),
      [id],
    );
    process.kill(process.pid, "SIGKILL");
  }
  const note = await api("notes");
  const qa = await api("qa");
  if (phase === "unsafe") {
    assert.equal(qa.status, 400);
    assert.equal(db.prepare("SELECT count(*) FROM paper_qa_turns").pluck().get(), 2);
    assert.equal((await write("overwritten", 2)).status, 200);
    console.log("Negative control on disposable copy. 0.9.0 QA GET 400, note PUT 200.");
  } else {
    assert.equal(qa.status, 200);
    assert.equal(qa.data.turns.length, phase === "restart" ? 2 : 1);
    assert.equal(
      note.data.note.markdown,
      phase === "restart" ? "new" : phase === "confirm" ? "rollback" : "original",
    );
    assert.equal(repo.getPaper(id).pdfPath, join(data, "pdfs/doc.pdf"));
    assert.equal(repo.getPaper(id).parsedMdPath, join(data, "parsed/doc.json"));
    if (phase === "upgrade") {
      assert.equal(
        db.prepare("SELECT image_path FROM highlights").pluck().get(),
        "clips/doc.png",
      );
      assert.equal(
        db.prepare("SELECT page FROM paper_reading_positions").pluck().get(),
        2,
      );
      assert.equal((await write("new", 1, note.scope)).status, 200);
      const answer = await question();
      assert.equal(answer.status, 200);
      assert(Object.hasOwn(answer.data, "source"));
    } else if (phase === "rollback") {
      assert.equal((await write("rollback", 1)).status, 200);
    }
  }
  repo.close();
}
