import { EditionView } from "@/components/newsletter/edition-view";
import { getCurrentEdition } from "@/services/editions";

export const dynamic = "force-dynamic"; // always reflects the latest published edition

export default async function HomePage() {
  const edition = await getCurrentEdition();
  if (!edition) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-deep-teal p-8 text-center text-white">
        <div>
          <h1 className="font-display text-5xl">Matcha <span className="italic text-bright-green">at Mesa</span></h1>
          <p className="mt-4 text-white/70">The first edition hasn&apos;t been published yet.</p>
        </div>
      </main>
    );
  }
  return <EditionView edition={edition} />;
}
