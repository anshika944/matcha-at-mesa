import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-deep-teal p-8 text-center text-white">
      <div>
        <p className="font-display text-7xl text-bright-green">404</p>
        <p className="mt-4 text-white/70">We couldn&apos;t find that edition.</p>
        <Link href="/" className="mt-6 inline-block rounded-full bg-bright-green px-6 py-3 text-sm font-semibold text-deep-teal">Back to the latest edition</Link>
      </div>
    </main>
  );
}
