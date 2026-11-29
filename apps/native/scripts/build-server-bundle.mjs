import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

// Select build inputs, never the developer's environment, volumes or installed dependencies.
const root = fileURLToPath(new URL('../../../', import.meta.url))
const out = fileURLToPath(new URL('../engine/dist/', import.meta.url))
const paths = ['.env.example','docker-compose.yml','scripts/install.sh','infra/nginx/default.conf',
  ...['Dockerfile','Dockerfile.providersim','.dockerignore','go.mod','go.sum','cmd','internal'].map(p => 'apps/backend-go/' + p),
  ...['Dockerfile','.dockerignore','.python-version','pyproject.toml','uv.lock','seccomp-chromium.json','src','scripts/entrypoint.sh'].map(p => 'apps/browser-service/' + p),
  ...['.dockerignore','src','public','vendor','config','patches','index.html','ui-preview.html','package.json','bun.lock','tsconfig*.json','vite.config.ts','postcss.config.js','tailwind.config.js'].map(p => 'apps/web/' + p)]
const files = execFileSync('git', ['ls-files','-co','--exclude-standard','-z','--',...paths], {cwd:root, encoding:'utf8',maxBuffer:8<<20}).split('\0').filter(Boolean)
const included = [...new Set(files)].filter(p => {
  if (/(^|\/)(testdata|__pycache__)(\/|$)|_test\.go$/.test(p)) return false
  if (p !== '.env.example' && /(^|\/)(\.env(\.|$)|\.git\/)|\.(pem|key|pfx|p12|sqlite|log)$/i.test(p)) throw Error('Unexpected private file in server build inputs: '+p)
  return existsSync(join(root,p)) && lstatSync(join(root,p)).isFile()
}).sort()
mkdirSync(out,{recursive:true})
const archive = join(out,'remote-server.tar.gz')
const tar = spawnSync('tar',['-czf',archive,'--null','-T','-'],{cwd:root,input:included.join('\0')+'\0',stdio:['pipe','inherit','inherit']})
if(tar.status !== 0) throw Error('Could not package remote server sources')
writeFileSync(join(out,'remote-server.sha256'),createHash('sha256').update(readFileSync(archive)).digest('hex')+'\n')
