import Image from "next/image";
import Link from "next/link";
import { LogOut } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/admin/auth";
import { signOut } from "../actions";

export default async function ProtectedAdminLayout({ children }: { children: React.ReactNode }) {
  const { admin } = await requireAdmin();   // layouts don't re-run on every navigation, so each page ALSO calls requireAdmin()
  return (
    <div className="min-h-screen bg-mint">
      <header className="border-b border-white/10 bg-deep-teal">
        <div className="mx-auto flex h-16 max-w-[86rem] items-center justify-between gap-4 px-5 sm:px-8">
          <Link href="/admin" className="flex items-center gap-3">
            <Image src="/assets/logos/mesa-logo-white.png" alt="Mesa School of Business" width={398} height={139} className="h-8 w-auto" />
            <span className="hidden font-display text-lg text-white sm:block">Matcha <span className="italic text-bright-green">admin</span></span>
          </Link>
          <div className="flex items-center gap-3">
            <span className="hidden text-sm text-white/70 sm:block">{admin.name}</span>
            <Badge variant="green">{admin.role}</Badge>
            <form action={signOut}>
              <Button type="submit" variant="outlineDark" size="sm"><LogOut /> Sign out</Button>
            </form>
          </div>
        </div>
      </header>
      {children}
    </div>
  );
}
