import { directionInput, venueInput } from "@/shared";
import { repository, type Repository } from "@/server/db";
import venues from "@/server/seed/venue-catalog.json";

// Explicit test preferences keep integration coverage independent of onboarding.
export function seedTestWorkspace(repo: Repository = repository()) {
  const existing = new Set(repo.listVenues().map(v => v.abbr));
  for (const venue of venues) {
    if (!existing.has(venue.abbr))
      repo.addVenue(venueInput.parse({ ...venue, enabled: true }));
  }
  if (repo.listDirections().length) return;
  for (const [slug, keywords] of Object.entries({
    "information-retrieval": ["information retrieval", "index construction", "query expansions"],
    "graph-analysis": ["graph analysis", "graph analytic"],
    "adaptive-ranking": ["adaptive ranking", "recommendation"],
    "model-comparison": ["model comparison", "large language model", "generative ai"],
    "data-analysis": ["data analysis", "learning process"],
    "model-evaluation": ["process reward model", "causal inference", "evidence-centered design"],
  })) {
    repo.addDirection(directionInput.parse({
      name: keywords[0], slug, keywords, enabled: true,
      rubricPrompt: "核验数据来源、比较基线和可重复性。",
    }));
  }
  repo.setProfile({ ...repo.profile()!, markdown: "示例研究者，关注复现实验。" });
}
