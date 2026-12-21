import Link from "next/link";
import { notFound } from "next/navigation";
import { EditionView } from "@/components/newsletter/edition-view";
import { requireAdmin } from "@/lib/admin/auth";
import { loadEditionsFrom } from "@/services/editions";

export const dynamic = "force-dynamic";

/** Draft preview: loads through the signed-in admin's session, so RLS (not this page) decides what is visible. */
export default async function PreviewPage({ params }: { params: Promise<{ slug: string }> }) {
  const { sb } = await requireAdmin();
  const [edition] = await loadEditionsFrom(sb, { slug: (await params).slug });
  if (!edition) notFound();
  return (
    <>
      <div className="no-print bg-tangerine-glow px-5 py-2 text-center text-sm font-semibold text-deep-teal">
        Admin preview · {edition.status === "published" ? "published" : "NOT public"} ·{" "}
        <Link href="/admin" className="underline underline-offset-2">Back to admin</Link>
      </div>
      <EditionView edition={edition} />
    </>
  );
}
