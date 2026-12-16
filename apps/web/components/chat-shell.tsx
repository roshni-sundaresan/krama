"use client";
import { useEffect, useRef, type ReactNode } from "react";

/** The Krama chat, folded away until needed. It opens by itself when there is something to approve or the address ends in #krama-chat. */
export function ChatShell({ summary, defaultOpen, children }: { summary: ReactNode; defaultOpen?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (window.location.hash === "#krama-chat" && ref.current) {
      ref.current.open = true;
      ref.current.scrollIntoView({ block: "start" });
    }
  }, []);
  return (
    <details ref={ref} id="krama-chat" className="card" open={defaultOpen} style={{ padding: 0 }}>
      <summary style={{ cursor: "pointer", padding: "12px 20px", listStyle: "none" }}>{summary}</summary>
      <div className="col" style={{ gap: 12, paddingBottom: 0 }}>{children}</div>
    </details>
  );
}
