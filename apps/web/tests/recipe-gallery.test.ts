import { afterEach, expect, test } from "bun:test"
import { fetchRecipeGallery, instantiateRecipe } from "../src/lib/recipe-gallery"

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

function respond(payload: unknown, status = 200) {
  globalThis.fetch = (async () => Response.json(payload, { status })) as typeof fetch
}

test("gallery distinguishes load errors and broken cards from empty results", async () => {
  const empty = { recipes: [], categories: {}, total: 0 }
  respond(empty, 503)
  await expect(fetchRecipeGallery()).rejects.toThrow("Could not load")
  respond({ ...empty, recipes: [{ name: "Missing fields" }] })
  await expect(fetchRecipeGallery()).rejects.toThrow("invalid template gallery")
  respond(empty)
  expect(await fetchRecipeGallery()).toEqual(empty)
})

test("gallery creation explains permission errors and uncertain outcomes", async () => {
  respond({ detail: "Workspace permission denied: tables.write" }, 403)
  await expect(instantiateRecipe("sample")).rejects.toThrow("permission")
  for (const payload of [null, {}, { id: " " }, { id: 10 }]) {
    respond(payload, 201)
    await expect(instantiateRecipe("sample")).rejects.toThrow("Check your workbooks")
  }
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch") }) as typeof fetch
  await expect(instantiateRecipe("sample")).rejects.toThrow("Check your workbooks")
})

test("gallery uses the recipe endpoint and returns the created workbook ID", async () => {
  const requests: string[] = []
  globalThis.fetch = (async (url, init) => {
    requests.push(`${init?.method} ${url}`)
    return Response.json({ id: "workbook-id" }, { status: 201 })
  }) as typeof fetch
  expect(await instantiateRecipe("a/b")).toBe("workbook-id")
  expect(requests).toEqual(["POST /api/templates/gallery/a%2Fb/instantiate"])
})
