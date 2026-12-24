import type { Series } from "./types";

const aliases = new Map(
  Object.entries({
    nips: "neurips",
    sigkdd: "kdd",
    mm: "acmmm",
    ls: "las",
    thewebconference: "www",
  }),
);
export function venueKey(name: string) {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return aliases.get(key) ?? (key || encodeURIComponent(name));
}

const a = new Set(
  "iclr icml neurips aaai kdd www acmmm acl chi cscw sigir cvpr iccv uist icde".split(
    " ",
  ),
);
const b = new Set(
  "ijcai emnlp colt aamas cikm wsdm ecmlpkdd icdm recsys iui icwsm naacl coling".split(
    " ",
  ),
);
const education = new Set("aied edm lak las icls cscl its icalt".split(" "));

export function calibrate(name: string, fallback: Series["ccfRank"] = "N") {
  const key = venueKey(name);
  const domainCore = education.has(key);
  const ccfRank = domainCore
    ? "N"
    : a.has(key)
      ? "A"
      : b.has(key)
        ? "B"
        : fallback;
  const ccfNote = domainCore
    ? "教育技术领域核心会议"
    : a.has(key) || b.has(key)
      ? "CCF 第七版（2026-03）"
      : null;
  return { ccfRank, ccfNote, domainCore };
}
