import { PageContent, PageHeader } from "@/design-system/patterns/workbench"
import { useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useAuth } from "@/lib/auth-context"
import { toast } from "@/lib/notify"
import {
  Search as SearchIcon,
  Loader2, ArrowRight,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useRole } from "@/lib/automation-hooks"
import { useCollect } from "@/lib/hooks"

const PRESETS = [
  { label: "IT Staffing India", query: "IT staffing companies Bangalore" },
  { label: "HR Consulting Pune", query: "HR consulting agencies Pune" },
  { label: "SaaS Founders", query: "SaaS companies India founders" },
  { label: "Ecommerce Brands", query: "ecommerce brands Mumbai" },
  { label: "Marketing Agencies", query: "digital marketing agencies Delhi" },
]

export default function SearchPage() {
  const { state } = useLocation()
  const { activeWorkspaceId } = useAuth()
  const [query, setQuery] = useState<string>(() =>
    state?.workspace === activeWorkspaceId && typeof state?.companyQuery === "string" ? state.companyQuery : ""
  )
  const collect = useCollect()
  const { canEdit, isLoading, role } = useRole()
  const navigate = useNavigate()

  const startSearch = (q: string) => {
    if (collect.isPending || !canEdit) return
    collect.mutate({ query: q }, {
      onSuccess: (result) => {
        if (!result.ok) return
        toast.success(`Search started: "${q}" — tracking progress in Tasks`)
        setQuery("")
        navigate(`/agents/${result.job_id}`)
      },
      onError: (error) => toast.error(error.message || "Could not start search"),
    })
  }

  const handleSearch = () => {
    if (!query.trim()) return
    startSearch(query.trim())
  }

  return (
    <div className="workbench-page">
      <PageHeader title="Search" />
      <PageContent>
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <SearchIcon aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Company search query" placeholder="Search companies across sources"
                autoFocus
                disabled={!canEdit || collect.isPending}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && handleSearch()}
                className="h-10 pl-10 text-base"
              />
            </div>
            <Button size="lg" aria-label="Search" onClick={handleSearch} disabled={!canEdit || collect.isPending || !query.trim()}>
              {collect.isPending ? <Loader2 className="animate-spin" /> : <ArrowRight />}
            </Button>
          </div>
          {!canEdit && !isLoading && (
            <p role="status" className="text-muted-foreground">
              {role === "unknown" ? "Could not verify search permissions. Refresh to try again." : "Starting a search requires editor access in this workspace."}
            </p>
          )}
          <div className="flex flex-wrap gap-2" role="group" aria-label="Example searches">
            {PRESETS.map((preset) => (
              <Button
                key={preset.query}
                variant="outline"
                title={preset.query}
                disabled={!canEdit || collect.isPending}
                onClick={() => startSearch(preset.query)}
              >
                {preset.label}
              </Button>
            ))}
          </div>
        </div>
      </PageContent>
    </div>
  )
}
