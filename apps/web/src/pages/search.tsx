import { SectionDisclosure } from "@/components/section-disclosure"
import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { toast } from "@/lib/notify"
import {
  Search as SearchIcon,
  Loader2, Plus,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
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
  const [query, setQuery] = useState("")
  const collect = useCollect()
  const navigate = useNavigate()

  const startSearch = (q: string) => {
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
    startSearch(query)
  }

  return (
    <div className="p-4 space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Search</h2>
      </div>

      {/* Search Bar */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <SearchIcon className="absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            aria-label="Company search query" placeholder="Search companies across sources"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSearch()}
            className="pl-9 h-10"
          />
        </div>
        <Button onClick={handleSearch} disabled={collect.isPending || !query.trim()}>
          {collect.isPending ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
          Search
        </Button>
      </div>

      {/* Presets */}
      <SectionDisclosure label="Example searches">
        <div className="grid gap-2 md:grid-cols-3">
          {PRESETS.map((preset) => (
            <button
              key={preset.query}
              title={preset.query} className="text-left p-3 rounded-lg border hover:bg-muted/50 transition-colors"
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
