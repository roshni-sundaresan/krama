"use client";

import { useRef, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";

/** A GET filter form that updates the results as you type (search) or change (select), without pressing Enter. */
export function LiveFilter({ children, className, style }: { children: ReactNode; className?: string; style?: React.CSSProperties }) {
  const router = useRouter();
  const path = usePathname();
  const form = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const apply = () => {
    const f = form.current;
    if (!f) return;
    const p = new URLSearchParams();
    new FormData(f).forEach((v, k) => { const s = String(v).trim(); if (s) p.set(k, s); });
    const qs = p.toString();
    router.replace(qs ? `${path}?${qs}` : path, { scroll: false });
  };
  const onInput = (e: React.FormEvent<HTMLFormElement>) => {
    if (timer.current) clearTimeout(timer.current);
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement && t.type !== "hidden") timer.current = setTimeout(apply, 250);
    else apply();
  };

  return (
    <form ref={form} method="get" action={path} className={className} style={style} onChange={onInput} onInput={onInput} onSubmit={(e) => { e.preventDefault(); apply(); }}>
      {children}
    </form>
  );
}
