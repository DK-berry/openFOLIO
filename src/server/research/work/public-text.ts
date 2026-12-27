export function publicText(text: string) {
  return text.replace(
    /(?:file:\/\/|\/(?:Users|home|private|tmp|var|Volumes|opt|Applications|Library)\/|(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\(?=[^\s\\]+\\))\S*/giu,
    "[路径已省略]",
  );
}

// Redact individual values before encoding, so paths cannot eat JSON delimiters.
export function publicJson(value: unknown) {
  return JSON.stringify(value, (_key, text) =>
    typeof text === "string" ? publicText(text) : text,
  );
}
