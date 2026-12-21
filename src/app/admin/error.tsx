"use client";

// Shown when a dashboard page throws. The message is deliberately generic: error text can contain internal details.
export default function AdminError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div role="alert" className="mx-auto mt-16 max-w-md rounded-2xl bg-white p-6 text-center text-deep-teal ring-1 ring-tangerine">
      <h1 className="font-display text-2xl">Something went wrong</h1>
      <p className="mt-2 text-sm">The page could not be loaded. Nothing has been changed. Try again, and if it keeps happening tell the site owner.</p>
      <button type="button" onClick={() => retry()} className="mt-4 rounded-full bg-deep-teal px-4 py-2 text-sm text-white">Try again</button>
    </div>
  );
}
