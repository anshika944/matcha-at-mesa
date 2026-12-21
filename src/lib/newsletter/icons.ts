import { createElement } from "react";
import { CalendarDays, GraduationCap, Plane, Rocket, Users, Mic, Sparkles, Trophy, Handshake, Newspaper, TrendingUp, type LucideIcon } from "lucide-react";

/** Allow-list so content (admin / Claude) can name an icon without arbitrary imports. */
const ICONS: Record<string, LucideIcon> = {
  "calendar-days": CalendarDays,
  "graduation-cap": GraduationCap,
  plane: Plane,
  rocket: Rocket,
  users: Users,
  mic: Mic,
  sparkles: Sparkles,
  trophy: Trophy,
  handshake: Handshake,
  newspaper: Newspaper,
  "trending-up": TrendingUp,
};

export function resolveIcon(name: string | null | undefined): LucideIcon {
  return (name && ICONS[name]) || Sparkles;
}

/** Renders the named icon (falls back to Sparkles). Returning an element avoids creating components during render. */
export function renderIcon(name: string | null | undefined, className?: string) {
  return createElement(resolveIcon(name), { className });
}
