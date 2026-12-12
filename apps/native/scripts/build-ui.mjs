import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const web = fileURLToPath(new URL('../../web/', import.meta.url))
for (const args of [['run', 'tsc', '-b'], ['run', 'vite', 'build', '--outDir', '../native/web', '--emptyOutDir']]) {
  const build = spawnSync('bun', args, {
    cwd: web, stdio: 'inherit', env: { ...process.env, VITE_OPENGTM_NATIVE: 'true' }
  })
  if (build.status !== 0) process.exit(build.status ?? 1)
}

// The offline tool needs only the public fields used in its exported report.
const snapshot = JSON.parse(readFileSync(new URL('../../backend-go/internal/demoseed/global100.json', import.meta.url), 'utf8'))
const companies = snapshot.map(row => ({
  domain: row.domain, name: row.name, industry: row.industry, country: row.country,
  employees: row.employee_count_exact, year: row.ranking_year, source: row.source_url
}))
writeFileSync(new URL('../web/global100.json', import.meta.url), JSON.stringify(companies))
