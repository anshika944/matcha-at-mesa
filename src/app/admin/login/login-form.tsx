"use client";

import { useActionState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { sendSignInLink, type LoginState } from "../actions";

const field = "mt-1.5 h-11 w-full rounded-xl border border-white/15 bg-white/5 px-4 text-sm text-white placeholder:text-white/40 focus:border-bright-green focus:outline-none focus:ring-2 focus:ring-bright-green/30";

export function LoginForm({ notice }: { notice?: string }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(sendSignInLink, undefined);
  const sentTo = state?.sentTo;
  return (
    <form action={action} className="mt-8 space-y-5" noValidate>
      <label className="block text-sm font-medium text-white/80">
        Email
        <input name="email" type="email" autoComplete="email" required defaultValue={sentTo} key={sentTo} className={field} placeholder="you@mesaschool.co" />
      </label>
      {sentTo ? (
        <div role="status" className="rounded-xl bg-white/5 p-4 text-sm leading-relaxed text-white/80 ring-1 ring-bright-green/40">
          <p className="font-medium text-white">Check your email</p>
          <p className="mt-1">If <span className="break-all text-white">{sentTo}</span> has admin access, a sign-in link is on its way. Only the newest link works, and only once.</p>
          <p className="mt-2 text-white/60">Nothing after a few minutes? Check your spam folder.</p>
        </div>
      ) : (
        <p role="alert" aria-live="polite" className="min-h-5 text-sm text-tangerine-glow">{state?.error ?? notice}</p>
      )}
      <Button type="submit" size="md" className="w-full" disabled={pending}>
        {pending && <Loader2 className="animate-spin" />}
        {pending ? "Sending…" : sentTo ? "Send a new link" : "Email me a sign-in link"}
      </Button>
    </form>
  );
}
