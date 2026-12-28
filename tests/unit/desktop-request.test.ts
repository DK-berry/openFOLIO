import { afterEach, expect, it, vi } from "vitest";
import { POST as settings } from "@/app/api/desktop/route";
import { POST as recommend } from "@/app/api/desktop/recommend/route";

afterEach(() => vi.unstubAllGlobals());

it.each([settings, recommend])("bounds desktop JSON before dispatch, including requests without a declared length", async (post) => {
  vi.stubGlobal("openfolio", { keys: {} });
  for (const [length, status] of [[16_384, 400], [16_385, 413]]) {
    const response = await post(new Request("http://localhost/api/desktop", {
      method: "POST",
      body: "{}".padEnd(length),
    }));
    expect(response.status).toBe(status);
  }
});

it("keeps recommendation on the desktop bridge", async () => {
  vi.stubGlobal("openfolio", undefined);
  try {
    const response = await recommend(new Request("http://localhost/api/desktop/recommend", {
      method: "POST",
      body: JSON.stringify({ topic: "marine ecology", catalogOnly: true }),
    }));
    expect(response.status).toBe(404);
  } finally {
    vi.unstubAllGlobals();
  }
});
