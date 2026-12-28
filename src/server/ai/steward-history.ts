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

// A semicolon ends the declaration by default. Only an explicit follow-on
// preference instruction shares its source span. Do not infer a verb from
// a word ending or require a study to use a particular subject.
const continuation =
  /^(?:(?:(?:and|also|please)\s+)*(?:include|exclude|enable|disable|prefer|avoid|always|never)\b|(?:也|还|并|同时)(?:要|请|需|希望|偏好|喜欢|启用|禁用))/iu;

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
    // Segment a same-length mask so a semicolon or sentence break inside a
    // quotation/code span cannot create a new declaration or echo. All
    // transmitted and stored text is still sliced from the original line.
    const mask = line.replace(
      /“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|\x60[^\x60]*\x60/gu,
      (quote) => "Q".repeat(quote.length),
    );
    for (const { segment, index } of sentences.segment(mask)) {
      let cursor = index;
      let raw = "";
      for (const piece of segment.split(/(?<=[;；])/u)) {
        const clause = line.slice(cursor, cursor + piece.length);
        cursor += piece.length;
        if (raw && !continuation.test(clause.trimStart())) {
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

// Look for the preference label inside an assistant premise, independent
// of its introductory words. Match an entire previously declared value,
// never a substring in a quotation, a code span or a study observation.
function recall(raw: string, declared: Set<string>) {
  const indent = raw.match(/^\s*(?:[-*]\s+)?/u)![0];
  const part = raw.slice(indent.length);
  const label =
    /\byour (?:reading )?preference (?:for|is)\s+|\byou prefer\s+|你的?(?:阅读)?偏好(?:是|为|[，,：:])\s*|你对/iu.exec(
      part,
    );
  if (!label || !declared.size) return;
  const lead = part.slice(0, label.index);
  if (/[;；:“‘「『>"'\x60]/u.test(lead)) return;
  const split = Math.max(lead.lastIndexOf(","), lead.lastIndexOf("，"));
  const tail = part.slice(label.index + label[0].length);
  // Match the entire declaration first. Its own punctuation (e.g. a DOI
  // or comma) is part of the value, never a guessed clause boundary.
  for (const entry of [...declared].sort((a, b) => b.length - a.length)) {
    const premise = label[0] === "你对" ? entry + "的偏好" : entry;
    if (!entry || !tail.startsWith(premise)) continue;
    const suffix = tail.slice(premise.length);
    // Require a punctuation boundary, not a longer identifier or noun
    // phrase. Unicode dashes may be adjacent to text in Chinese.
    if (/^[-./_]\p{L}|^[./-]\d/u.test(suffix)) continue;
    const boundary = /^\s*[\p{Pd}\p{Po}]+\s*/u.exec(suffix);
    if (suffix.trim() && !boundary) continue;
    const rest = suffix.slice(boundary?.[0].length ?? 0);
    const prefix = split < 0 ? "" : lead.slice(0, rest ? split + 1 : split);
    return indent + prefix + (prefix && rest ? " " : "") + rest;
  }
}

function isEcho(part: string, declared: Set<string>) {
  if (!part || quoted.test(part)) return false;
  const ack = acknowledgement.exec(part);
  const body = part.slice(ack?.[0].length ?? 0);
  // Older conversations can have explicit acknowledgements without the
  // original declaration. A bare matching word is not an acknowledgement.
  if (/^user preference\s*[:：]/iu.test(body)) return true;
  if (ack && preference.test(body)) return true;
  return !!(ack || preference.test(body)) && declared.has(value(body));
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
