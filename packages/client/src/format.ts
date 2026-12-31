import type { CopyStatus } from "@openbean/shared";

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const UNITS = [
  ["year", 31536000],
  ["month", 2592000],
  ["week", 604800],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
] as const;

/** "3 days ago" for anything recent, falling back to the raw date past a year. */
export function ago(iso: string) {
  const seconds = (Date.now() - Date.parse(iso)) / 1000;
  for (const [unit, size] of UNITS) {
    if (seconds >= size) return rtf.format(-Math.floor(seconds / size), unit);
  }
  return "just now";
}

/** "Dec 25", with the year when it isn't this one. */
export function day(isoDate: string) {
  const date = new Date(`${isoDate}T00:00:00`);
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}

/** "December 25, 2026" */
export const fullDay = (isoDate: string) =>
  new Date(`${isoDate}T00:00:00`).toLocaleDateString(undefined, { dateStyle: "long" });

/** The "YYYY-MM-DD" a moment fell on, here. */
export const localDate = (iso: string) => new Date(iso).toLocaleDateString("sv");

export const today = () => new Date().toLocaleDateString("sv");

/** "September 2026" from a "YYYY-MM". */
export const monthLabel = (ym: string) =>
  new Date(`${ym}-01T00:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });

/** "1,240 of 1,250 photos and videos are copied to this server (3.2 GB). 3 failed and will be retried." */
export function copiesText({ saved, total, failing, trashed, bytes }: CopyStatus) {
  const n = (value: number) => value.toLocaleString();
  const size = bytes < 1e9 ? `${n(Math.ceil(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
  return [
    `${n(saved)} of ${n(total)} photos and videos are copied to this server (${size}).`,
    failing && `${n(failing)} failed and will be retried.`,
    trashed && `That includes the space for ${n(trashed)} kept from deleted posts and photos.`,
  ]
    .filter(Boolean)
    .join(" ");
}
