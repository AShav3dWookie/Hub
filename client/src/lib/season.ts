/**
 * A Season field's text as the season it means: a whole number of 1 or more, else null (blank, 0,
 * 2.5 and "abc" all mean "no season", so the form never sends something the hub would refuse).
 */
export function parseSeason(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/** "S3", the way a log's season is shown. */
export function seasonLabel(season: number): string {
  return `S${season}`;
}
