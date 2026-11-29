import sharp from 'sharp'
import { readFile, readdir, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const base = fileURLToPath(new URL('../', import.meta.url))
const source = await readFile(new URL('../../web/public/opengtm-mark-v8.svg', import.meta.url))
async function icon(file, width, height, fraction, background) {
  const size = Math.round(Math.min(width, height) * fraction)
  const mark = await sharp(source, { density: 600 }).resize(size, size).png().toBuffer()
  await sharp({ create: { width, height, channels: 4, background } })
    .composite([{ input: mark, gravity: 'centre' }]).png().toFile(file)
}
const white = '#ffffff'
const transparent = { r: 0, g: 0, b: 0, alpha: 0 }
await mkdir(join(base, 'build'), { recursive: true })
await icon(join(base, 'build/icon.png'), 512, 512, 0.85, transparent)
for (const dir of ['android/app/src/main/res', 'ios/App/App/Assets.xcassets']) {
  const root = join(base, dir)
  for (const folder of await readdir(root, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue
    const location = join(root, folder.name)
    for (const filename of await readdir(location)) {
      if (!/^(ic_launcher.*|AppIcon.*|splash.*)\.png$/.test(filename)) continue
      const file = join(location, filename)
      const { width, height } = await sharp(await readFile(file)).metadata()
      const splash = filename.startsWith('splash')
      const foreground = filename.includes('foreground')
      await icon(file, width, height, splash ? .18 : foreground ? .62 : .82, foreground ? transparent : white)
    }
  }
}
