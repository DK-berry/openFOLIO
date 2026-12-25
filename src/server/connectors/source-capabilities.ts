// Optional publisher adapters are opt-in, with trusted origins supplied by the distribution.
// An unconfigured adapter must never intercept a user-defined acronym or initiate a request.
export const sources = {
  archiveKey: "",
  archiveUrl: "",
  archiveSource: "",
  archivePath: "",
  archiveDblp: "",
  journalKey: "",
  journalName: "",
  journalUrl: "",
  bookKey: "",
  volumeIsbns: [] as string[],
  indexUrl: "",
  indexHost: "",
  issns: {} as Record<string, string | string[]>,
  aliases: {} as Record<string, string>,
  prefixes: {} as Record<string, { prefix: string; queries: string[] }>,
  compare: ["CHB", "TASLP"],
};
