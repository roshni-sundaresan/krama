"use client";

import { useFormStatus } from "react-dom";
import type { ReactNode } from "react";

/** Submit button that shows progress while the form's server action runs (WF-06). */
export function PendingButton({ children, pendingText = "Working…", className = "btn primary", disabled, title, style, name, value }: {
  children: ReactNode; pendingText?: string; className?: string; disabled?: boolean; title?: string; style?: React.CSSProperties;
  /** Sent with the form when this button submits it (for example decision=APPROVE). */
  name?: string; value?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button className={className} name={name} value={value} disabled={disabled || pending} aria-disabled={disabled || pending} aria-busy={pending} title={title} style={style}>
      {pending ? <><span className="spin" aria-hidden /> {pendingText}</> : children}
    </button>
  );
}
