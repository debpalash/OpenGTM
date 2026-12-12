import { SectionDisclosure } from "@/components/section-disclosure"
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
  { label: "Recruitment Firms", query: "recruitment firms Hyderabad" },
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
    <div className="mx-auto w-full max-w-2xl p-5 pt-[12vh] space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Search</h1>
      </div>

      {!canEdit && !isLoading && (
        <p role="status" className="text-sm text-muted-foreground">
          {role === "unknown" ? "Could not verify search permissions. Refresh to try again." : "Starting a search requires editor access in this workspace."}
        </p>
      )}
      {/* Search Bar */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <SearchIcon className="absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            aria-label="Company search query" placeholder="Search companies across sources"
            disabled={!canEdit || collect.isPending}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && handleSearch()}
            className="pl-9 h-10"
          />
        </div>
        <Button aria-label="Search" onClick={handleSearch} disabled={!canEdit || collect.isPending || !query.trim()}>
          {collect.isPending ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
        </Button>
      </div>

      {/* Presets */}
      <SectionDisclosure label="Example searches">
        <div className="grid gap-2 md:grid-cols-3">
          {PRESETS.map((preset) => (
            <button
              key={preset.query}
              title={preset.query} className="text-left p-3 rounded-lg border hover:bg-muted/50 transition-colors"
              disabled={!canEdit || collect.isPending}
              onClick={() => startSearch(preset.query)}
            >
              <div className="text-sm font-medium">{preset.label}</div>

            </button>
          ))}
        </div>
      </SectionDisclosure>
    </div>
  )
}
