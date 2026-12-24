import { parseAbstractStructure } from "@/shared/abstract-structure";

export { decodeHtmlEntities } from "@/shared/html-entities";

export function formatReaderAbstract(raw: string | null | undefined) {
  return parseAbstractStructure(raw).sections;
}
