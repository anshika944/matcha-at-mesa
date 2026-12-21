import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EditionView } from "@/components/newsletter/edition-view";
import { editionLabel } from "@/lib/newsletter/format";
import { getAllEditions, getEditionBySlug } from "@/services/editions";

type Params = { edition: string };

// Newly published editions appear within a minute without a redeploy.
export const revalidate = 60;

export async function generateStaticParams() {
  return (await getAllEditions()).map((e) => ({ edition: e.slug }));
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const edition = await getEditionBySlug((await params).edition);
  if (!edition) return {};
  const description = edition.tagline ?? "The monthly newsletter from Mesa School of Business.";
  const image = edition.thumbnailUrl ?? edition.heroImage?.src;
  return {
    title: editionLabel(edition),
    description,
    openGraph: { title: edition.title, description, type: "article", images: image ? [image] : undefined },
    robots: edition.status === "published" ? undefined : { index: false },
  };
}

export default async function EditionPage({ params }: { params: Promise<Params> }) {
  const edition = await getEditionBySlug((await params).edition);
  if (!edition) notFound();
  return <EditionView edition={edition} />;
}
