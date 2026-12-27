import { outputContext } from "@/i18n/server/request";
import { gallery, galleryQuery } from "@/server/gallery";
import { localEndpoint } from "@/server/research/work/http";

export async function GET(request: Request) {
  const output = outputContext(request);
  return localEndpoint(request, (repo) =>
    gallery(repo, galleryQuery.parse(Object.fromEntries(new URL(request.url).searchParams)), output),
  );
}
