import { useQuery } from "@tanstack/react-query"
import { BookOpen, Heart, Plus, Star } from "lucide-react"
import { ConnectionHeader } from "./connection-header"

type StarSnapshot = { count: number; checkedAt: number }
const compactCount = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })
const refreshInterval = 5 * 60 * 1000

function savedStars(key: string): StarSnapshot | undefined {
  try {
    const snapshot = JSON.parse(localStorage.getItem(key) ?? "null")
    if (Number.isSafeInteger(snapshot?.count) && snapshot.count >= 0 &&
      Number.isSafeInteger(snapshot.checkedAt) && snapshot.checkedAt > 0 && snapshot.checkedAt <= Date.now()) return snapshot
  } catch { /* Missing or unavailable storage on a first launch. */ }
}

function GitHubStars({ repo, name, compact = false, refresh = true }: { repo: string; name: string; compact?: boolean; refresh?: boolean }) {
  const key = `opengtm.github-stars.${repo}`
  const stars = useQuery({
    queryKey: ["public-github-stars", repo],
    enabled: refresh && !window.openGTMDesktop,
    initialData: () => savedStars(key),
    initialDataUpdatedAt: 0,
    queryFn: async ({ signal }) => {
      const response = await fetch(`https://api.github.com/repos/${repo}`, {
        credentials: "omit", referrerPolicy: "no-referrer", cache: "no-cache", signal,
      })
      if (!response.ok) throw new Error("GitHub unavailable")
      const { stargazers_count: count } = await response.json()
      if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid star count")
      const snapshot: StarSnapshot = { count, checkedAt: Date.now() }
      try { localStorage.setItem(key, JSON.stringify(snapshot)) } catch { /* The in-memory count still updates. */ }
      return snapshot
    },
    staleTime: refreshInterval,
    refetchInterval: refreshInterval,
    retry: false,
  })
  const count = stars.data?.count
  if (count === undefined && window.openGTMDesktop) {
    if (compact) return null
    return <a href={`https://github.com/${repo}`} target="_blank" rel="noreferrer"><Star size={15} aria-hidden="true" /> GitHub</a>
  }
  const title = stars.data
    ? `${stars.data.count.toLocaleString()} GitHub stars · Checked ${new Date(stars.data.checkedAt).toLocaleString()}`
    : "GitHub star count unavailable"
  return <a className={compact ? "launcher-star-count" : undefined} href={`https://github.com/${repo}`} target="_blank" rel="noreferrer"
    aria-label={`Star ${name} on GitHub · ${count === undefined ? "Count unavailable" : `${count} stars`}`} title={title}>
    <Star size={compact ? 12 : 15} aria-hidden="true" /> {compact ? null : "GitHub"}
    <span>{count === undefined ? "—" : compact ? compactCount.format(count) : count.toLocaleString()}</span>
  </a>
}

export function LauncherProjectLinks({ refreshStars = true }: { refreshStars?: boolean }) {
  return <nav className="launcher-project-links" aria-label="Project links">
      <GitHubStars repo="debpalash/OpenGTM" name="OpenGTM" refresh={refreshStars} />
      <a href="https://opengtm.palash.dev" target="_blank" rel="noreferrer"><BookOpen size={15} /> Docs</a>
  </nav>
}

export function LauncherBrand({ refreshStars = true }: { refreshStars?: boolean }) {
  return <section className="launcher-brand" aria-label="OpenGTM project">
    <ConnectionHeader />
    <LauncherProjectLinks refreshStars={refreshStars} />
  </section>
}

const sponsorEmail = "sponsor@voicestudio.sh"

export function LauncherCommunity() {
  return <footer className="launcher-community" aria-label="People behind OpenGTM">
    <div className="launcher-creators">
      <div className="launcher-byline">
        <span className="launcher-credit-label">Built by</span>
        <a className="launcher-maintainer" href="https://github.com/debpalash" target="_blank" rel="noreferrer" title="@debpalash on GitHub">
          <img src="/launcher/palash-debnath.png" width="26" height="26" alt="" />
          Palash
        </a>
        <span className="launcher-coauthor">
          <span>&amp;</span>
          <a className="launcher-maintainer" href="https://github.com/velixio" target="_blank" rel="noreferrer" aria-label="Shimul on GitHub" title="@velixio on GitHub">
            <img src="/launcher/shimul-debnath.png" width="26" height="26" alt="" />
          </a>
          <a href="https://shimul.me" target="_blank" rel="noreferrer">Shimul</a>
        </span>
      </div>
      <nav className="launcher-other-projects" aria-label="Our other projects">
        <span className="launcher-credit-label">More from us</span>
        <span className="launcher-project">
          <a href="https://voicestudio.sh" target="_blank" rel="noreferrer">
            <img src="/launcher/voicestudio.svg" width="18" height="18" alt="" /> VoiceStudio
          </a>
          <GitHubStars repo="debpalash/VoiceStudio" name="VoiceStudio" compact />
        </span>
        <span className="launcher-project">
          <a href="https://supermetry.com" target="_blank" rel="noreferrer">
            <img src="/launcher/supermetry.svg" width="18" height="18" alt="" /> Supermetry
          </a>
          <GitHubStars repo="velixio/supermetry" name="Supermetry" compact />
        </span>
        <span className="launcher-project">
          <a href="https://github.com/velixio/paymux" target="_blank" rel="noreferrer">
            <img src="/launcher/paymux.svg" width="18" height="18" alt="" /> Paymux
          </a>
        </span>
      </nav>
    </div>
    <div className="launcher-sponsors">
      <a href="https://github.com/sponsors/debpalash" target="_blank" rel="noreferrer">
        <Heart size={15} aria-hidden="true" /> Sponsor
      </a>
      <div className="launcher-sponsor-logos">
        <a href="https://spicrawl.com" target="_blank" rel="noreferrer" aria-label="Strategic sponsor Spicrawl">
          <img src="/launcher/spicrawl.svg" alt="Spicrawl" width="83" height="19" />
        </a>
        <a className="launcher-sponsor-email" href={`mailto:${sponsorEmail}?subject=OpenGTM%20sponsorship`} target="_blank" rel="noreferrer"
          aria-label={`Email about sponsorship at ${sponsorEmail}`} title={sponsorEmail}>
          <Plus size={16} aria-hidden="true" />
        </a>
      </div>
    </div>
  </footer>
}
