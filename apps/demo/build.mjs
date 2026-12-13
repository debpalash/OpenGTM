import { execFileSync } from 'node:child_process'
import { copyFile, rename } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dir, '../..')
const web = resolve(root, 'apps/web')
for (const args of [['tsc', '-b'], ['vite', 'build', '--config', 'vite.demo.config.ts']]) {
  const command = Bun.spawn([process.execPath, 'run', ...args], { cwd: web, stdout: 'inherit', stderr: 'inherit' })
  const status = await command.exited
  if (status) process.exit(status)
}
await rename(resolve(import.meta.dir, 'dist/demo.html'), resolve(import.meta.dir, 'dist/index.html'))
await copyFile(resolve(import.meta.dir, '_headers'), resolve(import.meta.dir, 'dist/_headers'))

// Offer the source of this exact demo under AGPL §13. Keep local configs,
// build outputs, credentials, and Worker storage out of the public archive.
const files = []
for (const pattern of [
  'LICENSE', 'NOTICE', 'apps/backend-go/internal/demoseed/global100.json',
  'apps/docs/{README.md,package.json,bun.lock,wrangler.jsonc}',
  'apps/demo/{_headers,*.mjs}',
  'apps/web/{package.json,bun.lock,tsconfig*.json,vite*.ts,postcss.config.js,tailwind.config.js,demo.html,index.html}',
  'apps/web/config/*.ts', 'apps/web/patches/*.patch', 'apps/web/vendor/*.tgz',
  'apps/web/public/**/*.{png,svg,js,txt}', 'apps/web/src/**/*.{png,svg,ts,tsx,mts,mjs,css,json}',
]) {
  for await (const name of new Bun.Glob(pattern).scan({ cwd: root, onlyFiles: true })) {
    files.push(name.replaceAll('\\', '/'))
  }
}
execFileSync('tar', ['-czf', 'apps/demo/dist/opengtm-source.tar.gz', '-T', '-'], {
  cwd: root, input: files.sort().join('\n') + '\n',
})
