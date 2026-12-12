// First viewport, light mode, admin fixtures. Long text is the same across
// widths. Review the actual screenshot before changing a route's baseline.
type Copy = { desktop: number; phone: number; narrow: number; long?: number }
const baseline: Record<string, Copy> = {
  "/overview": { desktop: 42, phone: 41, narrow: 40 },
  "/chat": { desktop: 13, phone: 12, narrow: 12 },
  "/search": { desktop: 11, phone: 10, narrow: 10 },
  "/sources": { desktop: 11, phone: 10, narrow: 10 },
  "/signals": { desktop: 25, phone: 22, narrow: 22, long: 5 },
  "/watches": { desktop: 16, phone: 15, narrow: 15 },
  "/companies": { desktop: 28, phone: 18, narrow: 17 },
  "/people": { desktop: 45, phone: 19, narrow: 15 },
  "/audiences": { desktop: 12, phone: 11, narrow: 11 },
  "/leads": { desktop: 31, phone: 21, narrow: 18 },
  "/workbooks": { desktop: 27, phone: 13, narrow: 13 },
  "/templates": { desktop: 12, phone: 9, narrow: 9 },
  "/agents": { desktop: 39, phone: 27, narrow: 27 },
  "/outreach": { desktop: 13, phone: 12, narrow: 12 },
  "/campaigns": { desktop: 24, phone: 23, narrow: 23, long: 6 },
  "/automations": { desktop: 10, phone: 9, narrow: 9 },
  "/analytics": { desktop: 43, phone: 42, narrow: 27 },
  "/settings": { desktop: 18, phone: 10, narrow: 10 },
  "/agency": { desktop: 11, phone: 10, narrow: 10 },
  "/notifications": { desktop: 29, phone: 28, narrow: 28, long: 5 },
  "/workbooks/wb-1": { desktop: 33, phone: 31, narrow: 30 },
  "/watches?create=1": { desktop: 32, phone: 31, narrow: 31, long: 6 },
  "/watches?id=w-1": { desktop: 51, phone: 50, narrow: 50, long: 13 },
  "/watches (healthy)": { desktop: 13, phone: 12, narrow: 12 },
  "/watches (empty)": { desktop: 10, phone: 9, narrow: 9 },
  "/watches (flags unavailable)": { desktop: 13, phone: 10, narrow: 10, long: 5 }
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
