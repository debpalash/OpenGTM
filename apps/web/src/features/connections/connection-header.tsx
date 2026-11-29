import type { ReactNode } from "react"

export function ConnectionHeader({ children }: { children?: ReactNode }) {
  return <header className="gtm-connection-header">
    <img src="/opengtm-mark-v8.svg" width="34" height="34" alt="" />
    <strong>OpenGTM</strong>
    {children}
  </header>
}
