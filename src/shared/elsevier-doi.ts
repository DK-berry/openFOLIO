export function elsevierDoi(value?: string | null): string | undefined {
  return /^(?:(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*))?(10\.1016\/[a-z0-9._;()/:+-]+)$/i
    .exec(value?.trim() ?? "")?.[1]
    ?.toLowerCase();
}
