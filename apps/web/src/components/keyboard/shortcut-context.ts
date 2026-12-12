/** Let editors, IME composition and modal interactions own their keystrokes. */
export function shortcutBlocked(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return true
  const target = event.target
  if (target instanceof HTMLElement && (target.isContentEditable || target.closest(
    "input, textarea, select, [role=textbox], [role=searchbox], [role=combobox], [role=menu], [role=listbox]"
  ))) return true
  return Boolean(document.querySelector('dialog[open], [role="dialog"][data-open], [role="alertdialog"][data-open]'))
}
