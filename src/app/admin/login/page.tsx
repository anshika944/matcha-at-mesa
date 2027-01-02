import Image from "next/image";
import { LoginForm } from "./login-form";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const notice = error === "forbidden" ? "This account is not authorised for the admin area."
    : error === "link" ? "That link has expired or was already used. Ask for a new one below." : undefined;
  return (
    <main className="flex min-h-screen items-center justify-center bg-deep-teal px-5 py-12">
      <div className="w-full max-w-md rounded-[2rem] bg-deep-forest p-8 ring-1 ring-white/10 sm:p-10">
        <Image src="/assets/logos/mesa-logo-white.png" alt="Mesa School of Business" width={398} height={139} className="h-9 w-auto" priority />
        <h1 className="mt-8 font-display text-4xl text-white">
          Matcha <span className="italic text-bright-green">admin</span>
        </h1>
        <p className="mt-2 text-sm text-white/60">Authorised Career Prep team members only. We email you a link to sign in, so there is no password.</p>
        <LoginForm notice={notice} />
      </div>
    </main>
  );
}
