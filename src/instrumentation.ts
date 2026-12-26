export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    try {
      const { repository } = await import("./server/db");
      const { startJobRunner } = await import("./server/pipeline/job-runner");

      const { registerV3SocialAndPulseHooks } = await import("./server/social");

      const { cleanupPdfStaging, recoverPdfDownloads } = await import(
        "./server/pipeline/pdf"
      );
      const { startCacheCleanup } = await import("./server/social/cache");
      const desktop = globalThis.openfolio?.ready;
      const library = desktop
        ? await (await import("./server/db/desktop-library")).prepareDesktopLibrary()
        : undefined;
      const repo = library?.repo ?? repository();
      if (library) Object.assign(globalThis, { folioRepository: repo });
      const { bootstrapWorkspace } = await import("./server/seed/bootstrap");
      bootstrapWorkspace(repo);
      (await import("./server/ai/routing")).migrateDesktopSelection();
      (await import("./server/ai/orchestrator")).recoverRuns(repo);
      registerV3SocialAndPulseHooks(repo);

      const start = async () => {
        if (repo.client.prepare("SELECT 1 FROM workspace_state WHERE jobs_paused=1").get())
          return;
        if (
          process.env.FOLIO_DISABLE_SCHEDULERS === "1" ||
          process.env.NODE_ENV === "test" ||
          process.env.VITEST
        )
          return;
        recoverPdfDownloads(repo);
        await cleanupPdfStaging();
        startCacheCleanup(repo);
        startJobRunner(repo);
        if (process.env.FOLIO_ENABLE_SCHEDULES === "1") {
          (await import("./server/research/automations")).startAutomations(repo);
        }
        const { startBackupScheduler } = await import("./server/backup");
        startBackupScheduler();
        const { initializeDownloadsWatcher } = await import(
          "./server/publishers/downloads-bridge"
        );
        void initializeDownloadsWatcher(repo).catch(() =>
          console.warn("Folio 下载目录监听无法启动"),
        );
      };
      if (desktop && library) {
        const { scheduleFieldIndex } = await import("./server/db/read-model");
        desktop(async () => {
          await library.activate();
          // No jobs, backup writers or download watchers before publication.
          scheduleFieldIndex(repo.client);
          void start().catch(() => console.warn("后台任务未启动，请重新打开文库。"));
        });
        return;
      }
      await start();
    } catch (error) {
      // Next can keep the listening socket alive after a registration error.
      // End a failed desktop boot so the shell can offer a retry immediately.
      if (globalThis.openfolio?.ready) process.exit(1);
      throw error;
    }
  }
}
