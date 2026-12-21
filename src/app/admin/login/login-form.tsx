"use client";

import { useActionState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { signIn, type LoginState } from "../actions";

const field = "mt-1.5 h-11 w-full rounded-xl border border-white/15 bg-white/5 px-4 text-sm text-white placeholder:text-white/40 focus:border-bright-green focus:outline-none focus:ring-2 focus:ring-bright-green/30";

export function LoginForm({ notice }: { notice?: string }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(signIn, undefined);
  const message = state?.error ?? notice;
  return (
    <form action={action} className="mt-8 space-y-5" noValidate>
      <label className="block text-sm font-medium text-white/80">
        Email
        <input name="email" type="email" autoComplete="username" required className={field} placeholder="you@mesaschool.co" />
      </label>
      <label className="block text-sm font-medium text-white/80">
        Password
        <input name="password" type="password" autoComplete="current-password" required className={field} />
      </label>
      <p role="alert" aria-live="polite" className="min-h-5 text-sm text-tangerine-glow">{message}</p>
      <Button type="submit" size="md" className="w-full" disabled={pending}>
        {pending && <Loader2 className="animate-spin" />}
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
