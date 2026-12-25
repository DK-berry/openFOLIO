export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    const { repository } = await import("./server/db");
    const { startJobRunner } = await import("./server/pipeline/job-runner");

    const { registerV3SocialAndPulseHooks } = await import("./server/social");

    const { cleanupPdfStaging, recoverPdfDownloads } = await import(
      "./server/pipeline/pdf"
    );
    const { startCacheCleanup } = await import("./server/social/cache");
    const repo = repository();
    const { bootstrapWorkspace } = await import("./server/seed/bootstrap");
    bootstrapWorkspace(repo);
    (await import("./server/ai/routing")).migrateDesktopSelection();
    (await import("./server/ai/orchestrator")).recoverRuns(repo);
    registerV3SocialAndPulseHooks(repo);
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
  }
}
