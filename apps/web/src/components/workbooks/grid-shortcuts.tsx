import { Keyboard } from "lucide-react"
import { Button, Dialog } from "@/design-system/primitives"
import { Kbd } from "@/components/ui/kbd"

const shortcuts = [
  ["Move between cells", "Arrows"],
  ["Move by one screen", "Page Up / Down"],
  ["First or last cell on this page", "Ctrl / ⌘", "Home / End"],
  ["Preview a record", "Space"],
  ["Edit an input", "Enter or F2"],
  ["Save and move down or up", "Enter", "⇧ Enter"],
  ["Save and move right or left", "Tab", "⇧ Tab"],
  ["Cancel an edit or clear a range", "Esc"],
  ["Extend a range", "Shift", "Arrows"],
  ["Copy a range", "Ctrl / ⌘", "C"],
  ["Paste into input cells", "Ctrl / ⌘", "V"],
  ["Fill down from the top row", "Ctrl / ⌘", "D"],
]

export function WorkbookShortcuts() {
  return <Dialog.Root>
    <Dialog.Trigger render={<Button className="workbook-secondary" startIcon={<Keyboard aria-hidden="true" className="size-4" />} />}>
      Shortcuts
    </Dialog.Trigger>
    <Dialog.Popup size="sm">
      <Dialog.Header>
        <Dialog.Title>Workbook shortcuts</Dialog.Title>
        <Dialog.Description>Focus a cell to start. Double-click an input to edit it.</Dialog.Description>
      </Dialog.Header>
      <Dialog.Body>
        <dl className="divide-y text-sm">
          {shortcuts.map(([name, ...keys]) => (
            <div key={name} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <dt>{name}</dt>
              <dd className="flex items-center gap-1">{keys.map(key => <Kbd key={key}>{key}</Kbd>)}</dd>
            </div>
          ))}
        </dl>
      </Dialog.Body>
      <Dialog.Footer><Dialog.Close render={<Button />}>Close</Dialog.Close></Dialog.Footer>
    </Dialog.Popup>
  </Dialog.Root>
}
