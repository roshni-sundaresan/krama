import { layoutArchitecture, layoutToSvg, type Architecture, type DiagramMode } from "@krama/shared";

/**
 * The architecture drawn inline, simplified (one box per layer) or detailed (every component and connection).
 * The same layout is used for the Word and PDF downloads, so the file shows the same picture.
 */
export function ArchDiagram({ arch, mode = "detailed" }: { arch: Architecture; mode?: DiagramMode }) {
  const layout = layoutArchitecture(arch, mode);
  return (
    <div style={{ overflowX: "auto", border: "1px solid var(--line)", borderRadius: 8, background: "#fff" }} dangerouslySetInnerHTML={{ __html: layoutToSvg(layout) }} />
  );
}
