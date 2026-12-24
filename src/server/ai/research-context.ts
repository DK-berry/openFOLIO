import type { Repository } from "../db";

// Read at request time so edited preferences apply to the next model call.
export function researchContext(repo: Repository) {
  const profile = repo.profile();
  const directions = repo.listDirections()
    .filter(d => d.enabled)
    .sort((a, b) => b.weight - a.weight)
    .map(({ name, keywords, exclude, rubricPrompt }) => ({
      name, keywords: keywords.slice(0, 12), exclude: exclude.slice(0, 12),
      rubricPrompt: rubricPrompt.slice(0, 400),
    }));
  return {
    research_profile: profile ? {
      markdown: profile.markdown.slice(0, 1600),
      details: Object.fromEntries(
        Object.entries(profile.details).map(([key, values]) => [
          key, values.slice(0, 8).map(value => value.slice(0, 160)),
        ]),
      ),
    } : null,
    directions: directions.slice(0, 12),
  };
}
export type ResearchContext = ReturnType<typeof researchContext>;
