import type { ReactNode } from "react"
import "./glass-surface.css"

// Adapted from React Bits' Glass Surface (frosted renderer).
export function GlassSurface({ children, className }: { children: ReactNode; className: string }) {
  return <section className={`glass-surface--fallback ${className}`}>
    <span className="glass-surface__sheen" aria-hidden="true" />
    <span className="glass-surface__rim" aria-hidden="true" />
    <div className="glass-surface__content">{children}</div>
  </section>
}
