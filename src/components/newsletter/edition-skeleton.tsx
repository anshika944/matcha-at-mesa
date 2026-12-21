/** Loading skeleton that mirrors the real layout (nav, masthead, a section) to avoid layout shift. */
export function EditionSkeleton() {
  const bar = "animate-pulse rounded-full bg-white/10";
  return (
    <div role="status" aria-label="Loading newsletter" className="min-h-screen bg-deep-teal">
      <div className="h-16 border-b border-white/10"><div className="mx-auto flex h-full max-w-[86rem] items-center justify-between px-5 sm:px-8"><div className={`${bar} h-8 w-28`} /><div className={`${bar} hidden h-9 w-72 lg:block`} /></div></div>
      <div className="mx-auto max-w-[86rem] px-5 py-12 sm:px-8">
        <div className={`${bar} h-7 w-48`} />
        <div className="mt-8 grid gap-10 lg:grid-cols-[1.1fr_1fr]">
          <div><div className={`${bar} h-24 w-3/4 rounded-3xl`} /><div className={`${bar} mt-4 h-24 w-2/3 rounded-3xl`} /><div className={`${bar} mt-8 h-5 w-64`} /></div>
          <div className="animate-pulse rounded-[2rem] bg-white/[0.06] p-4"><div className="h-28 rounded-2xl bg-white/10" /><div className="mt-5 h-6 w-3/4 rounded-full bg-white/10" /><div className="mt-3 h-6 w-1/2 rounded-full bg-white/10" /></div>
        </div>
        <div className="mt-12 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="h-28 animate-pulse rounded-2xl bg-white/[0.06]" />)}</div>
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
