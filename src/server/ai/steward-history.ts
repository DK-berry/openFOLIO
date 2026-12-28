// Only researchContext(repo) supplies accepted preferences on later turns.
type Row = { id: string; role: string; content: string };
type Visible = { role: "assistant" | "user"; content: string };
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const command = /^(?:(?:请)?记住[，。：:\s]*|(?:please )?remember(?: that)?[,:.\s]+)/iu;
const preference =
  /^(?:my (?:reading )?preference is |i prefer |我(?:的(?:阅读)?偏好是|偏好|更喜欢))/iu;
const localTask =
  /^(?:to\s|(?:the )?(?:paper|authors?|experiment|trial|table|figure|theorem)\b|定理|图表?|论文|作者|实验|随后|请计算)/iu;
const quoted = /^[“‘「『>"'\x60]/u;
const acknowledgement =
  /^(?:noted|understood|已记录|已记下|已记住|i will remember(?: that)?)\s*[:：,，]?\s*/iu;
const value = (s: string) =>
  s
    .trim()
    .replace(/[;；.!。！]+$/u, "")
    .trim();

// Split a new subject and finite verb, keeping preference continuations
// such as "include ..." together with the original declaration.
function observation(text: string) {
  return /^(?:the|a|an|we|they|these|those|this|that|our)\s+(?:\S+\s+){0,8}(?:[a-z]+ed|was|were|is|are|has|had|found|gave|saw|took)\b/iu.test(
    text,
  );
}

function* spans(text: string) {
  let fence: string | undefined;
  for (const line of text.split(/(?<=\n)/u)) {
    const trimmed = line.trimStart();
    const delimiter = trimmed.match(/^(?:\x60{3,}|~{3,})/u)?.[0];
    if (fence || delimiter || trimmed.startsWith(">") || /^(?: {4}|\t)/.test(line)) {
      yield { raw: line, part: "" };
      if (!fence) fence = delimiter;
      else if (delimiter?.startsWith(fence)) fence = undefined;
      continue;
    }
    for (const { segment } of sentences.segment(line)) {
      // Keep a semicolon continuation in its declaration. Use the same
      // exclusions for a separate task, fact or quotation as for a lead.
      let raw = "";
      for (const clause of segment.split(/(?<=[;；])/u)) {
        const start = clause.trimStart();
        if (
          raw &&
          (localTask.test(start) ||
            observation(start) ||
            quoted.test(start) ||
            /^(?:compare\b|calculate\b|see\b|比较|计算|原文|引用)/iu.test(start))
        ) {
          yield { raw, part: raw.trim().replace(/^[-*]\s+/u, "") };
          raw = "";
        }
        raw += clause;
      }
      if (raw) yield { raw, part: raw.trim().replace(/^[-*]\s+/u, "") };
    }
  }
}

function declaration(part: string) {
  const prefix = command.exec(part);
  if (!prefix) return;
  const body = part.slice(prefix[0].length).trim();
  if (!body || localTask.test(body) || quoted.test(body)) return;
  return body;
}

// The proposal uses exactly the same sentence as history projection.
export function requestedMemory(text: string) {
  const first = spans(text).next().value;
  if (!first) return;
  const body = declaration(first.part);
  return body && body.length <= 300 ? body : undefined;
}

function legacy(part: string) {
  if (preference.test(part) && !/\b(?:because|since|rather than)\b|因为|由于/iu.test(part))
    return part;
  // Ordinary reference sentences can be experimental facts.
  const note = /^for later reference[,：:]\s*(.+)$/iu.exec(part)?.[1];
  return note && (preference.test(note) || /^[a-z0-9_-]+[.!]?$/iu.test(note)) ? note : undefined;
}

function rememberEchoes(declared: Set<string>, body: string) {
  for (const clause of [body, ...body.split(/[;；]/u)]) {
    declared.add(value(clause));
    declared.add(value(clause.replace(preference, "")));
  }
}

// Only strip a labelled premise when its entire value was declared in
// this history. Keep the independent clause and any following evidence.
function recall(raw: string, declared: Set<string>) {
  const cue =
    /^(\s*(?:[-*]\s+)?)(?:based on|given|following|in line with)\s+your (?:reading )?preference for\s+([^\n]+?)(?:[,，:：]\s*|$)/iu.exec(
      raw,
    ) ?? /^(\s*(?:[-*]\s+)?)(?:基于|根据|按照)你对(.+?)的偏好(?:[,，:：]\s*|$)/u.exec(raw);
  if (cue && declared.has(value(cue[2]))) return cue[1] + raw.slice(cue[0].length);
}

function isEcho(part: string, declared: Set<string>) {
  if (!part) return false;
  if (
    /^(?:user preference\s*[:：]|you prefer\b|your (?:reading )?preference is\b|(?:根据|按|依照)?你的?(?:阅读)?偏好|已记住你的)/iu.test(
      part,
    )
  )
    return true;
  const body = part.replace(acknowledgement, "");
  if (acknowledgement.test(part) && preference.test(body)) return true;
  return declared.has(value(body));
}

// No substring replacement. Historical rows without provenance cannot prove
// which free-form paraphrases depend on a memory. Keep independent sources.
export function stewardHistory(rows: readonly Row[], currentId: string): Visible[] {
  const declared = new Set<string>();
  const output: Visible[] = [];
  for (const { id, role, content } of rows) {
    if (role !== "user" && role !== "assistant") continue;
    if (id === currentId) {
      output.push({ role, content });
      continue;
    }
    let kept = "";
    for (const { raw, part } of spans(content)) {
      if (role === "user") {
        const body = declaration(part) ?? legacy(part);
        if (body) {
          rememberEchoes(declared, body);
          continue;
        }
      } else if (part) {
        if (isEcho(part, declared)) continue;
        kept += recall(raw, declared) ?? raw;
        continue;
      }
      kept += raw;
    }
    if (kept.trim() && !(kept !== content && /^\s*\d+\.\s*$/u.test(kept)))
      output.push({ role, content: kept });
  }
  return output;
}
