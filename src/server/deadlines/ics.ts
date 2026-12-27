import type { OutputContext } from "@/i18n/core/locale";
import type { ConferenceDeadlineItem } from "./types";

function escape(value: string) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n?|\n/g, "\\n")
    .replace(/[,;]/g, "\\$&");
}
function fold(line: string) {
  let out = "",
    bytes = 0;
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 75) {
      out += "\r\n ";
      bytes = 1;
    }
    bytes += size;
    out += character;
  }
  return out;
}
function stamp(iso: string) {
  return iso.slice(0, 19).replace(/[-:]/g, "") + "Z";
}
const englishLabels = {
  abstract: "Abstract deadline", submission: "Submission deadline",
  review_release: "Reviews released", rebuttal: "Rebuttal deadline",
  notification: "Decision notification", camera_ready: "Camera-ready deadline",
  conference: "Conference starts",
};

export function calendar(items: ConferenceDeadlineItem[], now = Date.now(), output?: OutputContext) {
  const en = output?.locale === "en-US";
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Folio//Conference Deadlines//" + (en ? "EN" : "ZH"),
    "CALSCALE:GREGORIAN",
  ];
  for (const item of items) {
    const rounds = new Map<string, number>();
    for (const m of item.milestones) {
      if (
        !["abstract", "submission", "notification", "conference"].includes(
          m.type,
        )
      )
        continue;
      const round = (rounds.get(m.type) ?? 0) + 1;
      rounds.set(m.type, round);
      if (Date.parse(m.dateIso) < now) continue;
      const title = item.title + " " + item.year + " · " + (en ? englishLabels[m.type] : m.label);
      const description = [
        item.domainCore ? (en ? "Core conference" : "领域核心会议") : "CCF " + item.ccfRank,
        m.comment,
        item.websiteUrl,
      ]
        .filter(Boolean)
        .join("\n");
      lines.push(
        "BEGIN:VEVENT",
        "UID:" + escape(item.id + "-" + m.type + "-" + round + "@folio.local"),
        "DTSTAMP:" + stamp(new Date(now).toISOString()),
        m.type === "conference"
          ? "DTSTART;VALUE=DATE:" + stamp(m.dateIso).slice(0, 8)
          : "DTSTART:" + stamp(m.dateIso),
        "SUMMARY:" + escape(title),
        "DESCRIPTION:" + escape(description),
      );
      if (item.websiteUrl) lines.push("URL:" + new URL(item.websiteUrl).href);
      if (item.place && m.type === "conference")
        lines.push("LOCATION:" + escape(item.place));
      lines.push(
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        "TRIGGER:-P1D",
        "DESCRIPTION:" + escape(title),
        "END:VALARM",
        "END:VEVENT",
      );
    }
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
