// Catalog slugs are a single path segment, never a URL, query or workbook ID.
export const recipeSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function requestedRecipe(params: URLSearchParams) {
  const values = params.getAll("recipe")
  return values.length === 1 && recipeSlug.test(values[0]) ? values[0] : null
}

export function recipeReviewPath(slug: string) {
  return `/templates?recipe=${encodeURIComponent(slug)}`
}

export function publicPlaybookUrl(slug: string) {
  return recipeSlug.test(slug) ? `https://opengtm.palash.dev/playbooks/${slug}/` : null
}
