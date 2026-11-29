import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const web = fileURLToPath(new URL('../../web/', import.meta.url))
for (const args of [['run', 'tsc', '-b'], ['run', 'vite', 'build', '--outDir', '../native/web', '--emptyOutDir']]) {
  const build = spawnSync('bun', args, {
    cwd: web, stdio: 'inherit', env: { ...process.env, VITE_OPENGTM_NATIVE: 'true' }
  })
  if (build.status !== 0) process.exit(build.status ?? 1)
}
