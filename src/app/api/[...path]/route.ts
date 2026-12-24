import { failure } from "@/server/http";
function unknownRoute() {
  return failure(404, "NOT_FOUND", "未知 API 路径");
}
export {
  unknownRoute as GET,
  unknownRoute as POST,
  unknownRoute as PATCH,
  unknownRoute as PUT,
  unknownRoute as DELETE,
};
