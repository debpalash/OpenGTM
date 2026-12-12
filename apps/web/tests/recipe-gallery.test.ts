import { afterEach, expect, test } from "bun:test"
import { fetchRecipeDetail, fetchRecipeGallery, instantiateRecipe } from "../src/lib/recipe-gallery"
import { publicPlaybookUrl, requestedRecipe } from "../src/lib/recipe-links"
import { loginReturnPath } from "../src/lib/login-return"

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

test("a recipe link cannot smuggle a destination or workspace data into a public link", () => {
  const params = new URLSearchParams("recipe=founder-outreach&workspace=private&key=secret")
  const slug = requestedRecipe(params)
  expect(slug).toBe("founder-outreach")
  expect(publicPlaybookUrl(slug!)).toBe("https://opengtm.palash.dev/playbooks/founder-outreach/")
  params.append("recipe", "another")
  expect(requestedRecipe(params)).toBeNull()
  for (const value of ["", "..", "../admin", "//example.com", "a?key=secret", "a#workspace", "a%2fb"]) {
    expect(requestedRecipe(new URLSearchParams({ recipe: value }))).toBeNull()
    expect(publicPlaybookUrl(value)).toBeNull()
  }
})

test("sign-in preserves internal review links but not external or malformed destinations", () => {
  const from = "/templates?recipe=founder-outreach"
  expect(loginReturnPath({ from })).toBe(from)
  for (const value of ["https://example.com", "//example.com", "/\\example.com", "/\t/example.com", "/a/..//example.com", { pathname: from }]) {
    expect(loginReturnPath({ from: value })).toBe("/overview")
  }
})

test("workflow review keeps column and provider order without exposing destination config", async () => {
  const columns = [
    { id: "company", name: "Company", type: "lead_field", lead_field: "company" },
    { id: "email", name: "Email", type: "waterfall", waterfall: ["website_scraper", "hunter_io"], verify: true },
    { id: "push", name: "Notify", type: "output", destination: "webhook" },
  ]
  const configured = { ...columns[2], destination_config: { url: "https://private.example" } }
  respond({ slug: "sample", workbook: { columns: [columns[0], columns[1], configured] } })
  expect(await fetchRecipeDetail("sample")).toEqual(columns)
})

test("missing, mismatched and malformed workflows cannot masquerade as a successful review", async () => {
  respond({}, 404)
  await expect(fetchRecipeDetail("missing")).rejects.toThrow("version")
  respond({}, 403)
  await expect(fetchRecipeDetail("sample")).rejects.toThrow("permission")
  const column = { id: "name", name: "Company", type: "lead_field" }
  for (const response of [
    { slug: "other", workbook: { columns: [column] } },
    { slug: "sample", workbook: { columns: [] } },
    { slug: "sample", workbook: { columns: [{ ...column, waterfall: [{}] }] } },
  ]) {
    respond(response)
    await expect(fetchRecipeDetail("sample")).rejects.toThrow("invalid template workflow")
  }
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
