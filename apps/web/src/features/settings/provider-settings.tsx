import "./provider-settings.css"
import { useState } from "react"
import { Search } from "lucide-react"
import { useProviders } from "@/lib/hooks"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { NativeSelect } from "@/components/ui/native-select"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/design-system/patterns/workbench"
import { ProviderCard } from "./provider-card"

export function ProviderSettingsPanel() {
  const { data, isLoading, isError, error, refetch } = useProviders()
  const [search, setSearch] = useState("")
  const [filter, setFilter] = useState("all")
  const [showAll, setShowAll] = useState(false)
  const providers = data?.providers ?? []
  const query = search.trim().toLocaleLowerCase()
  const matching = new Set(
    providers
      .filter(
        (provider) =>
          (filter === "all" ||
            provider.configured === (filter === "configured")) &&
          `${provider.name} ${provider.model} ${provider.free_tier}`
            .toLocaleLowerCase()
            .includes(query)
      )
      .map((provider) => provider.id)
  )
  const sorted = [...providers].sort(
    (a, b) =>
      Number(b.is_default) - Number(a.is_default) ||
      Number(b.configured) - Number(a.configured) ||
      a.name.localeCompare(b.name)
  )

  // Keep cards mounted so filtering or folding the catalog never discards a draft.
  const managed = sorted.filter(provider => provider.configured || provider.is_default)
  const initialCount = managed.length || 3
  const expandable = !query && filter === "all" && sorted.length > Math.max(5, initialCount)
  const folded = expandable && !showAll
  const shownCount = folded ? initialCount : matching.size

  return (
    <section
      aria-label="AI providers"
      className="provider-settings space-y-3"
    >
      {isError && data && (
        <div role="alert" className="text-xs text-destructive">
          Showing saved settings.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void refetch()}
          >
            Try again
          </button>
        </div>
      )}
      {isError && !data ? (
        <ErrorState error={error} retry={() => void refetch()} />
      ) : isLoading ? (
        <div
          className="provider-list"
          aria-label="Loading provider settings"
        >
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : (
        <>
          {(sorted.length > 4 || query || filter !== "all") && (
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <Label htmlFor="provider-search" className="sr-only">
                  Search AI providers
                </Label>
                <div className="relative">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute left-2 top-2.5 size-3.5 text-muted-foreground"
                  />
                  <Input
                    id="provider-search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="pl-7"
                    placeholder="Search"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="provider-filter" className="sr-only">
                  Configuration
                </Label>
                <NativeSelect
                  id="provider-filter"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                >
                  <option value="all">All</option>
                  <option value="configured">Configured</option>
                  <option value="available">Not configured</option>
                </NativeSelect>
              </div>
              <p role="status" className="sr-only">
                {shownCount} of {providers.length} providers
              </p>
            </div>
          )}
          {providers.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              No AI providers are available.
            </p>
          ) : (
            matching.size === 0 && (
              <div className="rounded-md border p-4 text-sm">
                <p>No matching providers</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    setSearch("")
                    setFilter("all")
                  }}
                >
                  Clear filters
                </Button>
              </div>
            )
          )}
          <div id="provider-list" className="provider-list" hidden={matching.size === 0}>
            {sorted.map((provider, index) => (
              <div key={provider.id} hidden={!matching.has(provider.id) || (folded && index >= initialCount)}>
                <ProviderCard provider={provider} />
              </div>
            ))}
          </div>
          {expandable && (
            <Button variant="ghost" size="sm" aria-expanded={showAll} aria-controls="provider-list" onClick={() => setShowAll(!showAll)}>
              {showAll ? "Show fewer" : "Show all " + sorted.length + " providers"}
            </Button>
          )}
        </>
      )}
    </section>
  )
}
