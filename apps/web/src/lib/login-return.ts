import { safeInternalPath } from "./notify"
import { recipeReviewPath, recipeSlug, requestedRecipe } from "./recipe-links"

export function loginReturnPath(state: unknown) {
  const from = (state as { from?: unknown } | null)?.from
  if (typeof from !== "string" || /\s/.test(from) || !safeInternalPath(from)) return "/overview"
  // Check again after resolving dot segments, which can expose a leading //.
  const { pathname, search, hash } = new URL(from, "https://login.invalid")
  return safeInternalPath(pathname + search + hash) ?? "/overview"
}

// SSO comes back to /login in a new document without React Router state.
// Carry just the public recipe slug in this tab, never an arbitrary redirect.
const pendingRecipe = "opengtm.sso.recipe"

export function rememberSSORecipe(from: string) {
  const { pathname, searchParams } = new URL(from, "https://login.invalid")
  const slug = pathname === "/templates" ? requestedRecipe(searchParams) : null
  try {
    if (slug) sessionStorage.setItem(pendingRecipe, slug)
    else sessionStorage.removeItem(pendingRecipe)
  } catch { /* Storage is optional for sign-in. */ }
}

export function clearSSORecipe() {
  try { sessionStorage.removeItem(pendingRecipe) } catch { /* Storage is unavailable. */ }
}

export function ssoRecipePath(hash: string) {
  if (!new URLSearchParams(hash.slice(1)).get("sso_access_token")) return null
  try {
    const slug = sessionStorage.getItem(pendingRecipe)
    return slug && recipeSlug.test(slug) ? recipeReviewPath(slug) : null
  } catch { return null }
}
