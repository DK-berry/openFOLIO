// Modifiers can change the order of supported hits, never create one. In
// particular a figure number is not evidence for the number of treatments.
const families = [
  [/\blow(?:er|est)?\b|(?<!降|减)低/iu, /\bhigh(?:er|est)?\b|(?<!提|增)高/iu],
  [/\bsmall(?:er|est)?\b|小(?!说)/iu, /\blarge(?:r|st)?\b|大(?!五|概|约|学)/iu],
  [/\bwith\b|带有|包含|含有/iu, /\bwithout\b|没有|不含|无(?!论)/iu],
  [/\bbefore\b|之前|以前|前测/iu, /\bafter\b|之后|以后|后测/iu],
  [/\bpositive\b|正向|阳性|正(?=相关|效应|系数)/iu, /\bnegative\b|负向|阴性|负(?=相关|效应|系数)/iu],
  [
    /\btwo\b|(?<!\d)2(?!\d)|[两二](?=[种个项次组类条路张套步])/iu,
    /\bthree\b|(?<!\d)3(?!\d)|三(?=[种个项次组类条路张套步])/iu,
    /\bfour\b|(?<!\d)4(?!\d)|四(?=[种个项次组类条路张套步])/iu,
  ],
];

function occurrences(text: string, pattern: RegExp) {
  return text.matchAll(new RegExp(pattern, "giu"));
}

export function isModifier(word: string) {
  return families.some((family) => family.some((pattern) => pattern.test(word)));
}

// Distance from a qualifier to a subject in the same sentence. A colon can
// introduce a value after the subject, as in "pressure: high".
function proximity(text: string, at: number, length: number, subject: RegExp) {
  const start = Math.max(0, at - 100);
  let best = 0;
  for (const found of occurrences(text.slice(start, at + length + 100), subject)) {
    const from = start + found.index;
    const before = from + found[0].length <= at;
    if (!before && from < at + length) continue;
    const gap = before ? text.slice(from + found[0].length, at) : text.slice(at + length, from);
    if (/[.!?。！？]/u.test(gap)) continue;
    if (/[;；,，]/u.test(gap)) {
      best = Math.max(best, 1);
      continue;
    }
    const distance = gap.trim().length + Number(before && !/[:：=]/.test(gap)) * 3;
    best = Math.max(best, distance <= 2 ? 10 : distance <= 14 ? 6 : 3);
  }
  return best;
}

export function qualifiers(query: string, subjects: RegExp[]) {
  const result = [];
  for (const family of families) {
    for (const wanted of family) {
      const found = query.match(wanted);
      if (!found || found.index === undefined) continue;
      let best = 0;
      let target;
      for (const subject of subjects) {
        const weight = proximity(query, found.index, found[0].length, subject);
        if (weight > best) {
          best = weight;
          target = subject;
        }
      }
      if (target) result.push({ family, wanted, target });
    }
  }
  return result;
}

export function qualify(query: ReturnType<typeof qualifiers>, text: string) {
  let score = 0;
  const terms = [];
  for (const { family, wanted, target } of query) {
    let positive = 0;
    let negative = 0;
    let term;
    for (const pattern of family) {
      for (const found of occurrences(text, pattern)) {
        const { index: at, 0: value } = found;
        if (
          /^\d/.test(value) &&
          /(?:fig(?:ure)?|tab(?:le)?|eq(?:uation)?|[图表])\.?\s*$/i.test(text.slice(Math.max(0, at - 12), at))
        )
          continue;
        const weight = proximity(text, at, value.length, target);
        if (pattern === wanted) {
          if (weight > positive) {
            term = value;
            positive = weight;
          }
        } else negative = Math.max(negative, weight);
      }
    }
    if (term) terms.push(term);
    score += positive - (negative > positive ? negative : negative / 2);
  }
  return { score, terms };
}
