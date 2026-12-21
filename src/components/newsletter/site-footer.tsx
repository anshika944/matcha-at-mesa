import Image from "next/image";

export function SiteFooter() {
  return (
    <footer className="bg-midnight py-12 text-white">
      <div className="mx-auto flex max-w-[86rem] flex-col items-start justify-between gap-6 px-5 sm:flex-row sm:items-center sm:px-8">
        <Image src="/assets/logos/mesa-logo-white.png" alt="Mesa School of Business" width={398} height={139} className="h-10 w-auto" />
        <p className="text-sm text-white/60">
          <span className="font-display text-base text-white">Matcha <span className="italic text-bright-green">at Mesa</span></span>
          <span className="mx-2">·</span>The monthly newsletter from Mesa School of Business
        </p>
      </div>
    </footer>
  );
}
