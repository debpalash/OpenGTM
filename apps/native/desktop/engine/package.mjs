import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

// The bundled engine is one root filesystem archive described by manifest.json.
// Every backend checks the manifest before use and the archive before importing it.
export async function readManifest(resources, arch = process.arch) {
  const manifest = JSON.parse(await readFile(join(resources, 'manifest.json'), 'utf8'))
  if (manifest.format !== 1 || manifest.arch !== arch) throw new Error('Unsupported local engine package.')
  if (!/^[a-f0-9]{64}$/.test(manifest.sha256) || !Number.isSafeInteger(manifest.bytes) || manifest.bytes <= 0) throw new Error('Invalid local engine manifest.')
  return manifest
}

export async function verifyArchive(archive, manifest) {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(archive)) { hash.update(chunk); bytes += chunk.length }
  if (bytes !== manifest.bytes || hash.digest('hex') !== manifest.sha256) throw new Error('Local engine archive failed integrity verification.')
}

export const updatable = manifest => /^\d+\.\d+\.\d+$/.test(manifest.componentVersion || '')
