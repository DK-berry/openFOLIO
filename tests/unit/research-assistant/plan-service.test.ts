import { expect, it } from "vitest";
import { openRepository } from "@/server/db";
import { noteScope } from "@/server/db/note-scope";
import { plans } from "@/server/research/assistant/plan-service";
const start = {
  v: 2,
  requestId: "one",
  template: "reading_plan",
  spec: { limit: 30, order: "saved_desc", groupBy: "question", recommendCount: 5 },
};
it("persists an empty selection, replays only the same body, and closes without a task", async () => {
  const repo = openRepository(":memory:", { bare: true });
  try {
    const service = plans(repo, noteScope(repo), () => repo);
    const id = await service.create(start);
    expect(await service.create(start)).toBe(id);
    const result = await service.read(id);
    expect(result.snapshot).toMatchObject({ id, latestSeq: 1, openGates: [] });
    expect(result.count).toBe(0);
    const close = { v: 2, expectedSeq: 1, kind: "discard", requestId: "two" };
    await expect(service.execute(id, { ...close, requestId: "one" })).rejects.toThrow("CONFLICT");
    await service.execute(id, close);
    await service.execute(id, close);
    expect((await service.read(id)).snapshot).toMatchObject({ state: "cancelled", latestSeq: 2 });
    expect(service.byRequest("two")).toBe(id);
    expect(repo.client.prepare("SELECT count(*) FROM research_tasks").pluck().get()).toBe(0);
  } finally {
    repo.close();
  }
});
