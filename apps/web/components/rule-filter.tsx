"use client";

import { useState, type ReactNode } from "react";

/** Switches a list of rule results between "blocking only" and "all checks". Items carry the class lvl-BLOCK or lvl-WARN. */
export function RuleFilter({ blocking, warnings, children }: { blocking: number; warnings: number; children: ReactNode }) {
  const [only, setOnly] = useState(blocking > 0);
  return (
    <div className="col" style={{ gap: 10 }} data-only={only ? "1" : "0"}>
      <style>{`[data-only="1"] .lvl-WARN{display:none}`}</style>
      <div className="row" style={{ gap: 6 }} role="group" aria-label="Which checks to show">
        <button type="button" className={`btn sm${only ? " primary" : ""}`} onClick={() => setOnly(true)} aria-pressed={only}>Blocking only ({blocking})</button>
        <button type="button" className={`btn sm${only ? "" : " primary"}`} onClick={() => setOnly(false)} aria-pressed={!only}>All checks ({blocking + warnings})</button>
      </div>
      {children}
    </div>
  );
}
