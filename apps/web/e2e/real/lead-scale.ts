import { execFileSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"

/** Opt-in only, after setup on a fresh local test database. No external services. */
export async function checkLeadScale(page: Page) {
  const host = new URL(page.url()).hostname
  if (!["localhost", "127.0.0.1"].includes(host) || process.env.PGHOST !== "127.0.0.1" || !process.env.PGPORT || !process.env.PGDATABASE) {
    throw new Error("The scale fixture requires a local disposable stack and explicit PGHOST, PGPORT and PGDATABASE")
  }
  const workspace = await page.evaluate(() => localStorage.getItem("yupcha_workspace_id"))
  if (!workspace) throw new Error("Missing first-run workspace")
  // Use the existing sample's columns and the current test workspace only.
  // A missing or ambiguous sample fails \gset before any writes.
  const sql = String.raw`
    BEGIN;
    SELECT set_config('app.workspace_id', :'ws', true);
    SELECT gen_random_uuid()::text AS book, columns_config::text AS cols
      FROM workbooks WHERE workspace_id=:'ws' AND id LIKE 'sample-%'
      AND NOT EXISTS (SELECT 1 FROM leads WHERE workspace_id=:'ws') \gset
    -- This is a legacy read benchmark. Load snapshots without replaying
    -- 150,001 canonical entity writes. The setting ends at COMMIT.
    SET LOCAL opengtm.record_repointing = 'true';
    INSERT INTO leads (workspace_id,company,email,score,status,source)
    SELECT :'ws','Scale Account '||i,'qa'||i||'@example.test',1+(i%99),'new','qa'
    FROM generate_series(1,100000) i;
    INSERT INTO leads (workspace_id,company,score,status,source)
    VALUES (:'ws','Harbor Needle',0,'new','qa');
    INSERT INTO workbooks (id,workspace_id,name,status,source_type,source_config,columns_config,
      total_rows,completed_rows,sync_to_leads,budget_spent_usd)
    VALUES (:'book',:'ws','Scale QA','draft','empty','{}',:'cols'::json,50000,0,false,0);
    INSERT INTO workbook_rows (workbook_id,workspace_id,position,data,enrichments)
    SELECT :'book',:'ws',i-1,json_build_object('company','Portfolio '||i),'{}'
    FROM generate_series(1,50000) i;
    COMMIT;
    SELECT :'book';`
  const book = execFileSync("psql", ["-XqAtw", "-v", "ON_ERROR_STOP=1", "-v", `ws=${workspace}`], {
    input: sql, encoding: "utf8", timeout: 180_000
  }).trim().split(/\r?\n/).at(-1)!
  expect(book).toMatch(/^[\da-f-]{36}$/)

  let start = Date.now()
  await page.goto("/leads")
  await expect(page.getByText(/^Scale Account \d+$/).first()).toBeVisible({ timeout: 15_000 })
  const leadsMs = Date.now() - start
  await expect(page.getByText("Harbor Needle", { exact: true })).toHaveCount(0)
  start = Date.now()
  await page.getByLabel("Search leads", { exact: true }).fill("Harbor Needle")
  await expect(page.getByText("Harbor Needle", { exact: true })).toBeVisible({ timeout: 10_000 })
  const searchMs = Date.now() - start
  await page.getByRole("button", { name: "More lead actions" }).click()
  const csv = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: "Export leads as CSV" }).click()
  const download = await csv
  const lines = (await readFile(await download.path(), "utf8")).trim().split(/\r?\n/)
  expect(lines).toHaveLength(2)
  expect(lines[1]).toContain("Harbor Needle")

  start = Date.now()
  await page.goto(`/workbooks/${book}`)
  await expect(page.getByText("Portfolio 1", { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  const workbookMs = Date.now() - start
  start = Date.now()
  await page.getByLabel("Search rows", { exact: true }).fill("Portfolio 50000")
  await expect(page.getByText("Portfolio 50000", { exact: true }).first()).toBeVisible({ timeout: 10_000 })
  return { leadsMs, searchMs, workbookMs, rowSearchMs: Date.now() - start }
}
