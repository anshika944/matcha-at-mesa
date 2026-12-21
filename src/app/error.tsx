"use client";

export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-deep-teal p-8 text-center text-white">
      <div>
        <p className="font-display text-4xl">Something went <span className="italic text-bright-green">wrong</span></p>
        <p className="mt-3 text-white/70">We couldn&apos;t load this edition. Please try again.</p>
        <button type="button" onClick={reset} className="mt-6 rounded-full bg-bright-green px-6 py-3 text-sm font-semibold text-deep-teal transition hover:bg-green hover:text-white active:scale-95">Try again</button>
      </div>
    </main>
  );
}
