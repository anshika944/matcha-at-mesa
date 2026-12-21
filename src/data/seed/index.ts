import { editionSchema } from "@/lib/validation/newsletter";
import type { Edition } from "@/types/newsletter";
import { december2026 } from "./december-2026";

/** Seed editions are validated at import time so bad data fails loudly. */
export const seedEditions: Edition[] = [december2026].map((e) => editionSchema.parse(e));
