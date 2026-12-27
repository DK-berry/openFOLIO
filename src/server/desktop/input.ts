import type { z } from "zod";
import { InvalidInput, optionalJson } from "../http";

// Older desktop clients send JSON without a content-type. Keep that wire
// contract while enforcing the same byte limit with or without Content-Length.
export async function desktopInput<T>(request: Request, schema: z.ZodType<T>) {
  try {
    const data = await optionalJson(request, schema, 16_384);
    if (data !== undefined) return { success: true as const, data };
  } catch (error) {
    if (error instanceof InvalidInput && error.status === 413)
      return { success: false as const, status: 413 };
  }
  return { success: false as const, status: 400 };
}
