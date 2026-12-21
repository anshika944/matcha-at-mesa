import Link from "next/link";

export default function AdminNotFound() {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-2xl bg-white p-6 text-center text-deep-teal ring-1 ring-border-mint">
      <h1 className="font-display text-2xl">Not found</h1>
      <p className="mt-2 text-sm">That edition or story does not exist, or you do not have access to it.</p>
      <Link href="/admin" className="mt-4 inline-block text-sm underline">Back to all editions</Link>
    </div>
  );
}
