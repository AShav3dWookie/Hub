/**
 * The day a watch was finished, as the phone's own calendar sees it, written the way the app
 * writes every other log date (`YYYY-MM-DD`). The hub dates the log by the same local day.
 */
export function formatWatchedDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
