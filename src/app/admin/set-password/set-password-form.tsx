"use client";

import { useActionState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { setPassword, type SetPasswordState } from "../actions";

const field = "mt-1.5 h-11 w-full rounded-xl border border-white/15 bg-white/5 px-4 text-sm text-white focus:border-bright-green focus:outline-none focus:ring-2 focus:ring-bright-green/30";

export function SetPasswordForm() {
  const [state, action, pending] = useActionState<SetPasswordState, FormData>(setPassword, undefined);
  return (
    <form action={action} className="mt-8 space-y-5" noValidate>
      <label className="block text-sm font-medium text-white/80">New password
        <input name="password" type="password" autoComplete="new-password" required minLength={12} className={field} />
      </label>
      <label className="block text-sm font-medium text-white/80">Confirm password
        <input name="confirm" type="password" autoComplete="new-password" required minLength={12} className={field} />
      </label>
      <p role="alert" aria-live="polite" className="min-h-5 text-sm text-tangerine-glow">{state?.error}</p>
      <Button type="submit" size="md" className="w-full" disabled={pending}>
        {pending && <Loader2 className="animate-spin" />}{pending ? "Saving…" : "Save password"}
      </Button>
    </form>
  );
}
