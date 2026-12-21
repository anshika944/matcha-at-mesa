/** Re-mounts on every navigation, replaying a CSS-only fade (works without JS, never hides content on failure). */
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="page-enter">{children}</div>;
}
