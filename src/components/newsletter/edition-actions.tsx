"use client";

import { useState } from "react";
import { Check, Download, Share2 } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";

export function ShareButton({ title, variant = "outlineDark", size = "sm", className }: { title: string; variant?: ButtonProps["variant"]; size?: ButtonProps["size"]; className?: string }) {
  const [copied, setCopied] = useState(false);

  async function share() {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title, url });
        return;
      } catch (err) {
        if ((err as DOMException).name === "AbortError") return; // user dismissed the sheet
      }
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt("Copy this link", url);
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Button type="button" variant={variant} size={size} onClick={share} className={className} aria-live="polite">
      {copied ? <Check /> : <Share2 />}
      {copied ? "Link copied" : "Share"}
    </Button>
  );
}

/** Uses the edition's generated PDF when one exists; otherwise opens the print dialog (Save as PDF). */
export function DownloadPdfButton({ pdfUrl, variant = "outlineDark", size = "sm", className }: { pdfUrl: string | null; variant?: ButtonProps["variant"]; size?: ButtonProps["size"]; className?: string }) {
  if (pdfUrl) {
    return (
      <Button asChild variant={variant} size={size} className={className}>
        <a href={pdfUrl} download>
          <Download /> Download PDF
        </a>
      </Button>
    );
  }
  return (
    <Button type="button" variant={variant} size={size} className={className} onClick={() => window.print()} title="Opens the print dialog — choose “Save as PDF”">
      <Download /> Download PDF
    </Button>
  );
}
