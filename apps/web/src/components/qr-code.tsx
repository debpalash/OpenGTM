import { useMemo } from "react"
import encodeQR from "qr"

/** Quiet zone, in modules, that scanners expect around a QR code. */
const QUIET = 4

/** The dark modules of the QR code for `text` as one SVG path, and the side length in modules. */
export function qrPath(text: string): { path: string; size: number } {
  const rows = encodeQR(text, "raw", { ecc: "medium", border: QUIET })
  let path = ""
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue
      let run = 1
      while (row[x + run]) run++
      path += `M${x} ${y}h${run}v1h-${run}z`
      x += run
    }
  })
  return { path, size: rows.length }
}

/**
 * A QR code drawn in the page, with no network request. It is always dark on
 * white, whatever the theme: phone cameras read that most reliably.
 */
export function QrCode({ value, label, className }: { value: string; label: string; className?: string }) {
  const { path, size } = useMemo(() => qrPath(value), [value])
  return <svg role="img" aria-label={label} className={className} viewBox={`0 0 ${size} ${size}`}
    shapeRendering="crispEdges" xmlns="http://www.w3.org/2000/svg">
    <rect width={size} height={size} fill="#fff" />
    <path d={path} fill="#000" />
  </svg>
}
