import type { Edition } from "@/types/newsletter";

const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];

export function editionLabel(e: Pick<Edition, "month" | "year">) {
  return `${MONTHS[e.month - 1]} ${e.year}`;
}

export function editionSlug(month: number, year: number) {
  return `${MONTHS[month - 1].toLowerCase()}-${year}`;
}

/** Sort key: newest first when sorted descending. */
export function editionOrder(e: Pick<Edition, "month" | "year">) {
  return e.year * 12 + e.month;
}

export function formatDate(iso: string | null) {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
}
