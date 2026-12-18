import { createContext } from "react"

export interface ShellHeaderSlots {
  title: HTMLElement | null
  actions: HTMLElement | null
}

/**
 * Where the app shell wants a page's title and actions. Undefined outside the
 * shell (hosted demo, UI preview), where PageHeader renders in place.
 */
export const ShellHeaderContext = createContext<ShellHeaderSlots | undefined>(undefined)
