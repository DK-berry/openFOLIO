import { body, respond } from "@/server/http";
import {
  extractInput,
  extractMatrix,
  matrixExtractResponse,
} from "@/server/synthesis";

export function POST(request: Request) {
  return respond(matrixExtractResponse, async (repo) => {
    const input =
      request.body && request.headers.get("content-length") !== "0"
        ? await body(request, extractInput, 16384)
        : {};
    return extractMatrix(repo, input);
  });
}
