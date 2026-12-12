import { useEffect, useMemo, useRef } from "react"
import { useNavigate } from "react-router-dom"
import {
  Command, CommandEmpty, CommandGroup, CommandInput,
  CommandItem, CommandList, CommandSeparator,
} from "@/components/ui/command"
import { Users, Download, Moon, Sun, Plus, ListChecks } from "lucide-react"
import { useLeads } from "@/lib/hooks"
import { downloadLeadsCSV } from "@/lib/api"
import { toast } from "@/lib/notify"
import { useTheme } from "@/design-system/theme/use-theme"
import { NAVIGATION_AREAS, UTILITY_NAVIGATION } from "@/components/app-shell/navigation"
import { writeDismissed } from "@/features/onboarding/onboarding-steps"

export function CommandMenuContent({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  const navigate = useNavigate()
  // The dialog shell can open before this lazy list arrives; then the dialog
  // itself holds focus, so move it to the field. Otherwise leave focus to the
  // dialog (autoFocus would pre-empt its record of where to return focus).
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const input = inputRef.current
    const popup = input?.closest('[data-slot="dialog-content"]')
    if (input && popup && popup.contains(document.activeElement) && document.activeElement !== input) {
      input.focus()
    }
  }, [])
  const { data: leads } = useLeads({ limit: "100" }, { enabled: open })

  const go = (path: string) => {
    navigate(path)
    setOpen(false)
  }

  const { colorScheme, setPreference } = useTheme()
  const isDark = colorScheme === "dark"

  const toggleTheme = () => {
    setPreference(isDark ? "light" : "dark")
    setOpen(false)
  }

  const leadItems = useMemo(() => {
    return (Array.isArray(leads) ? leads : []).slice(0, 20).map((lead) => ({
      id: lead.id,
      label: lead.company,
      sub: lead.city || lead.specialization || "",
    }))
  }, [leads])

  return (
    <Command label="Search commands">
      <CommandInput ref={inputRef} placeholder="Type a command or search..." />
      <CommandList>
        <CommandEmpty>No results found.</CommandEmpty>

        {[...NAVIGATION_AREAS, { id: "utility", label: "Utility", pages: UTILITY_NAVIGATION }].map((area) => (
          <CommandGroup key={area.id} heading={area.label}>
            {area.pages.map((item) => (
              <CommandItem
                key={item.to}
                value={`${area.label} ${item.label}`}
                onSelect={() => go(item.to)}
              >
                <item.icon className="mr-2 size-4" aria-hidden="true" />
                {item.label}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}

        <CommandSeparator />

        <CommandGroup heading="Actions">
          <CommandItem onSelect={() => { go("/chat"); setOpen(false) }}>
            <Plus className="mr-2 size-4" />
            New collection
          </CommandItem>
          <CommandItem onSelect={() => { writeDismissed(false); go("/overview") }}>
            <ListChecks className="mr-2 size-4" />
            Show setup guide
          </CommandItem>
          <CommandItem onSelect={() => {
            setOpen(false)
            void downloadLeadsCSV().catch(() => toast.error("Couldn’t export leads"))
          }}>
            <Download className="mr-2 size-4" />
            Export CSV
          </CommandItem>
          <CommandItem onSelect={toggleTheme}>
            {isDark ? <Sun className="mr-2 size-4" /> : <Moon className="mr-2 size-4" />}
            {isDark ? "Switch to light mode" : "Switch to dark mode"}
          </CommandItem>
        </CommandGroup>

        {leadItems.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Leads">
              {leadItems.map((lead) => (
                <CommandItem
                  key={lead.id}
                  onSelect={() => go(`/leads?search=${encodeURIComponent(lead.label)}`)}
                >
                  <Users className="mr-2 size-4" />
                  <span>{lead.label}</span>
                  {lead.sub && (
                    <span className="ml-auto text-xs text-muted-foreground">{lead.sub}</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </Command>
  )
}
