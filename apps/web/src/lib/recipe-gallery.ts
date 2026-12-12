import { z } from "zod"
import { recipeSlug } from "./recipe-links"

const count = z.number().int().nonnegative()
const gallerySchema = z.object({
  recipes: z.array(z.object({
    slug: z.string().regex(recipeSlug),
    name: z.string().trim().min(1),
    description: z.string(),
    category: z.string(),
    icon: z.string(),
    columns_count: count,
    column_types: z.record(z.string(), count),
  })),
  categories: z.record(z.string(), z.object({ label: z.string(), color: z.string() })),
  total: count,
})

export async function fetchRecipeGallery(signal?: AbortSignal) {
  const response = await fetch("/api/templates/gallery", { signal })
  if (!response.ok) throw new Error("Could not load the template gallery.")
  const result = gallerySchema.safeParse(await response.json().catch(() => null))
  if (!result.success) throw new Error("The server returned an invalid template gallery.")
  return result.data
}

// Only project the parts of the installed workflow used for review. In
// particular, an output can name a destination without exposing its config.
const text = z.string().trim().min(1)
const columnSchema = z.object({
  id: text,
  name: text,
  type: text,
  lead_field: text.optional(),
  provider: text.optional(),
  waterfall: z.array(text).optional(),
  target_field: text.optional(),
  condition: text.optional(),
  verify: z.boolean().optional(),
  formula: text.optional(),
  prompt: text.optional(),
  max_steps: count.optional(),
  icp: z.object({ description: text.optional() }).optional(),
  channels: z.object({ explicit_sources: z.array(text).optional() }).optional(),
  target_rows: count.optional(),
  destination: text.optional(),
})
const detailSchema = z.object({
  slug: z.string(),
  workbook: z.object({ columns: z.array(columnSchema).min(1) }),
})

export type RecipeColumn = z.infer<typeof columnSchema>

export async function fetchRecipeDetail(slug: string, signal?: AbortSignal) {
  if (!recipeSlug.test(slug)) throw new Error("Invalid template link.")
  const response = await fetch(`/api/templates/gallery/${slug}`, { signal })
  if (response.status === 404) throw new Error("This template is not available in this version of OpenGTM.")
  if (response.status === 403) throw new Error("You don’t have permission to view this template.")
  if (!response.ok) throw new Error("Could not load the template workflow.")
  const result = detailSchema.safeParse(await response.json().catch(() => null))
  if (!result.success || result.data.slug !== slug) throw new Error("The server returned an invalid template workflow.")
  return result.data.workbook.columns
}

export async function instantiateRecipe(slug: string) {
  const unconfirmed = new Error("Could not confirm creation. Check your workbooks before retrying.")
  const response = await fetch(`/api/templates/gallery/${encodeURIComponent(slug)}/instantiate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }).catch(() => { throw unconfirmed })
  if (response.status === 403) throw new Error("You need permission to create workbooks in this workspace.")
  if (response.status === 404) throw new Error("This template is no longer available. Refresh the gallery.")
  if (!response.ok) throw unconfirmed
  const id: unknown = (await response.json().catch(() => null))?.id
  if (typeof id !== "string" || !id.trim()) throw unconfirmed
  return id.trim()
}
