// A separate process verifies that filtering survives application restart.
// Only open the test-created database, and capture the request in memory.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openRepository } from "@/server/db";
import { createSteward } from "@/server/ai/steward";

async function main() {
  const root = process.env.FOLIO_DATA_DIR!;
  const database = join(root, "one", "app.db");
  assert(
    process.env.FOLIO_DISABLE_LLM === "1" &&
      existsSync(database) &&
      existsSync(join(root, "test-root")),
  );
  globalThis.fetch = async () => {
    throw Error("network disabled");
  };
  const repo = openRepository(database, { bare: true });
  try {
    let captured: unknown;
    const steward = createSteward(repo, {
      conversationId: "restart",
      model: { apiKey: "fixture", model: "offline", baseUrl: "https://offline.invalid/v1" },
      request: async (_, init) => {
        captured = JSON.parse(String(init?.body)).messages;
        return new Response(null, { status: 503 });
      },
    });
    await steward.turn("Give the next reading step.");
    assert(captured);
    console.log(
      JSON.stringify({
        messages: captured,
        history: steward.history().messages.map((m) => m.content),
      }),
    );
  } finally {
    repo.close();
  }
}
void main();
