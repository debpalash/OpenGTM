// First viewport, light mode, admin fixtures. Long text is the same across
// widths. Review the actual screenshot before changing a route's baseline.
type Copy = { desktop: number; phone: number; narrow: number; long?: number }
const baseline: Record<string, Copy> = {
  "/overview": { desktop: 49, phone: 43, narrow: 43 },
  "/chat": { desktop: 27, phone: 21, narrow: 21 },
  "/search": { desktop: 24, phone: 18, narrow: 18 },
  "/sources": { desktop: 14, phone: 8, narrow: 8 },
  "/signals": { desktop: 21, phone: 13, narrow: 13, long: 5 },
  "/watches": { desktop: 12, phone: 6, narrow: 6 },
  "/companies": { desktop: 31, phone: 18, narrow: 17 },
  "/people": { desktop: 48, phone: 19, narrow: 15 },
  "/audiences": { desktop: 15, phone: 9, narrow: 9 },
  "/leads": { desktop: 34, phone: 19, narrow: 18 },
  "/workbooks": { desktop: 16, phone: 9, narrow: 9 },
  "/templates": { desktop: 42, phone: 36, narrow: 36, long: 15 },
  "/agents": { desktop: 25, phone: 19, narrow: 19 },
  "/outreach": { desktop: 16, phone: 10, narrow: 10 },
  "/campaigns": { desktop: 23, phone: 17, narrow: 17 },
  "/automations": { desktop: 13, phone: 7, narrow: 7 },
  "/analytics": { desktop: 62, phone: 44, narrow: 36 },
  "/settings": { desktop: 29, phone: 16, narrow: 16 },
  "/agency": { desktop: 14, phone: 8, narrow: 8 },
  "/notifications": { desktop: 23, phone: 17, narrow: 17, long: 5 },
  "/workbooks/wb-1": { desktop: 35, phone: 28, narrow: 27 },
  "/watches?create=1": { desktop: 32, phone: 26, narrow: 26, long: 5 },
  "/watches?id=w-1": { desktop: 45, phone: 39, narrow: 39, long: 6 },
  "/watches (healthy)": { desktop: 12, phone: 6, narrow: 6 },
  "/watches (empty)": { desktop: 13, phone: 7, narrow: 7 },
  "/watches (flags unavailable)": { desktop: 16, phone: 10, narrow: 10, long: 5 }
}

type Metrics = {
  words: number
  shellWords: number
  longTextWords: number
  duplicates: string[]
  repeatedLinks: string[]
  smallTargets: string[]
  overflow: number
}

export function regressions(route: string, project: string, metrics: Metrics): string[] {
  const base = baseline[route]
  if (!base || (project !== "desktop" && project !== "phone" && project !== "narrow")) {
    return [`Review the screenshot and add a copy baseline for ${route} on ${project} in policy.ts`]
  }
  const issues = metrics.duplicates.map(name => `Repeated control “${name}”`)
  for (const link of metrics.repeatedLinks) issues.push(`Multiple links to ${link}`)
  if (metrics.overflow > 1) issues.push(`Horizontal overflow of ${metrics.overflow}px`)
  if (project !== "desktop" && metrics.smallTargets.length) {
    issues.push(`Touch targets under 32px: ${metrics.smallTargets.join(", ")}`)
  }

  // A wrapped line, timestamps and font fallback can move a few words across
  // the viewport edge. Bound longer copy and the shared toolbar separately.
  const maxWords = base[project] + Math.max(8, Math.ceil(base[project] * 0.2))
  const maxLong = (base.long ?? 0) + 7
  const maxShell = project === "desktop" ? 9 : 6
  if (metrics.words <= metrics.shellWords) issues.push("No visible words in the page body")
  if (metrics.words > maxWords) issues.push(`Visible words ${metrics.words} exceed ${maxWords}`)
  if (metrics.longTextWords > maxLong) issues.push(`Long text words ${metrics.longTextWords} exceed ${maxLong}`)
  if (metrics.shellWords > maxShell) issues.push(`Navigation words ${metrics.shellWords} exceed ${maxShell}`)
  return issues
}
