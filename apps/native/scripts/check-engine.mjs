import { readFile, stat } from 'node:fs/promises'
const root = new URL('../engine/dist/', import.meta.url)
const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'))
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
if (!((await stat(new URL('update-components.py', root))).isFile()) || manifest.componentVersion !== pkg.engineComponentVersion || manifest.arch !== 'x64' || manifest.format !== 1 || !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
    (await stat(new URL('runtime.tar.gz', root))).size !== manifest.bytes) {
  throw new Error('Build the Windows engine with npm run build:engine before packaging.')
}
