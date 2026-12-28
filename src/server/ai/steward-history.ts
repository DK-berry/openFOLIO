// A chat statement must not become an independent, permanent copy of a
// preference. Only researchContext(repo) may attach accepted, enabled memory
// to a later request. The stored transcript and the current input stay intact.
export function requestedMemory(text: string) {
  const match =
    /^(?:请)?记住(?:我)?[，。：:\s]*(.{1,300})$/u.exec(text) ??
    /^(?:please )?remember(?: that)?[,:.\s]+(.{1,300})$/iu.exec(text);
  return match?.[1];
}

type Row = { id: string; role: string; content: string };
type Visible = { role: "assistant" | "user"; content: string };
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const legacy =
  /^(?:for later reference[,：:]\s*|my (?:reading )?preference is |i prefer |我(?:的(?:阅读)?偏好是|偏好|更喜欢))(.{1,300})$/iu;
const recalled =
  /^(?:(?:i (?:will |have )|i['’](?:ll|ve) )(?:remember(?:ed)?|noted your preference)\b|i remember (?:that )?you\b|user preference\s*[:：]|(?:you prefer|your (?:reading )?preference is|(?:based on|given|following|per) your preferences?)\b|(?:已|我(?:已|会)?)记住|(?:按|根据|依照)?你(?:的)?(?:阅读)?偏好)/iu;
const acknowledgement = /^(?:noted|understood|已记录|已记下)\s*[:：,，]\s*/iu;
const value = (text: string) =>
  text
    .trim()
    .replace(/[.!。！]+$/u, "")
    .trim();

// Old messages do not identify which preference (if any) a reply used.
// Only omit explicit declaration/recall sentences and standalone echoes of
// those declarations. Never search-and-replace memory text in other prose.
export function stewardHistory(rows: readonly Row[], currentId: string): Visible[] {
  const declared = new Set<string>();
  const output: Visible[] = [];
  for (const { id, role, content } of rows) {
    if (role !== "user" && role !== "assistant") continue;
    if (id === currentId) {
      output.push({ role, content });
      continue;
    }
    let fence: string | undefined;
    let kept = "";
    for (const line of content.split(/(?<=\n)/u)) {
      const trimmed = line.trimStart();
      const delimiter = trimmed.match(/^(?:`{3,}|~{3,})/u)?.[0];
      if (fence || delimiter || trimmed.startsWith(">") || /^(?: {4}|\t)/.test(line)) {
        kept += line;
        if (!fence) fence = delimiter;
        else if (delimiter?.startsWith(fence)) fence = undefined;
        continue;
      }
      const clauses = line.split(/(?<=[;；])/u);
      for (const clause of clauses)
        for (const { segment } of sentences.segment(clause)) {
          const part = segment.trim().replace(/^[-*]\s+/u, "");
          if (role === "user") {
            const reference =
              /^for later reference[,：:]\s*(?:see|cf|refer to|figure|table|page|https?)\b/iu.test(
                part,
              );
            const preference = reference
              ? undefined
              : (requestedMemory(part) ?? legacy.exec(part)?.[1]);
            if (preference) {
              declared.add(value(preference));
              continue;
            }
          } else if (
            recalled.test(part) ||
            declared.has(value(part.replace(acknowledgement, "")))
          ) {
            continue;
          }
          kept += segment;
        }
    }
    if (kept.trim()) output.push({ role, content: kept });
  }
  return output;
}
