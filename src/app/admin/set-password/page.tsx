import Image from "next/image";
import { redirect } from "next/navigation";
import { lookupAdmin } from "@/lib/admin/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { SetPasswordForm } from "./set-password-form";

export default async function SetPasswordPage() {
  const sb = await createSupabaseServerClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) redirect("/admin/login?error=link");
  let profile; try { profile = await lookupAdmin(sb); } catch { throw new Error("Could not verify admin access."); }
  if (!profile) { await sb.auth.signOut(); redirect("/admin/login?error=forbidden"); }
  return (
    <main className="flex min-h-screen items-center justify-center bg-deep-teal px-5 py-12">
      <div className="w-full max-w-md rounded-[2rem] bg-deep-forest p-8 ring-1 ring-white/10 sm:p-10">
        <Image src="/assets/logos/mesa-logo-white.png" alt="Mesa School of Business" width={398} height={139} className="h-9 w-auto" priority />
        <h1 className="mt-8 font-display text-4xl text-white">Set your <span className="italic text-bright-green">password</span></h1>
        <p className="mt-2 text-sm text-white/60">Hello {profile.name}. Choose a password of at least 12 characters.</p>
        <SetPasswordForm />
      </div>
    </main>
  );
}
