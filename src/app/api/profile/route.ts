import { checkBrowserLibrary } from "@/server/library-session";
import { z } from "zod";
import { respond, body } from "@/server/http";
import { libraryEndpoint } from "@/server/v7-http";
import { profile, profileInput } from "@/shared";
import { workspaceStatus, bootstrapWorkspace } from "@/server/seed/bootstrap";
export async function GET(request?: Request) {
  const denied = request && checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(profile, (repo) => {
    const data = repo.profile();
    if (data) return { ...data, ...workspaceStatus(repo) };
  });
}
export async function PUT(request: Request) {
  const denied = checkBrowserLibrary(request);
  if (denied) return denied;
  return respond(profile, async (repo) => {
    const data = repo.setProfile(await body(request, profileInput));
    if (data) return { ...data, ...workspaceStatus(repo) };
  });
}
export async function PATCH(request: Request) {
  return libraryEndpoint(request, async (repo) => {
    await body(request, z.strictObject({ onboardingCompleted: z.literal(true) }));
    bootstrapWorkspace(repo);
    repo.client.exec("UPDATE workspace_state SET onboarding_completed=1 WHERE id=1");
    return workspaceStatus(repo);
  });
}
