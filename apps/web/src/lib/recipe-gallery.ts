import { z } from "zod"

const count = z.number().int().nonnegative()
const gallerySchema = z.object({
  recipes: z.array(z.object({
    slug: z.string().trim().min(1),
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
