import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkDirectory, parseMetadata } from './check-update-metadata.mjs'

const script = fileURLToPath(new URL('./check-update-metadata.mjs', import.meta.url))
const installer = 'OpenGTM-0.1.22-Windows-x64.exe'
const image = 'OpenGTM-0.1.22-Linux-x86_64.AppImage'
const digest = bytes => createHash('sha512').update(bytes).digest('base64')

// The layout electron-builder 26 writes for an NSIS installer and an AppImage.
function metadata(name, bytes, { version = '0.1.22', extra = '' } = {}) {
  return 'version: ' + version + '\nfiles:\n  - url: ' + name + '\n    sha512: ' + digest(bytes) + '\n    size: ' + bytes.length + '\n' + extra +
    'path: ' + name + '\nsha512: ' + digest(bytes) + "\nreleaseDate: '2026-11-30T10:00:00.000Z'\n"
}

async function release(t, change) {
  const directory = await mkdtemp(join(tmpdir(), 'opengtm-metadata-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const files = {
    [installer]: Buffer.from('windows installer'), [installer + '.blockmap']: Buffer.from('block map'),
    [image]: Buffer.from('linux image'), 'OpenGTM-0.1.22-macOS-arm64.zip': Buffer.from('mac')
  }
  files['latest.yml'] = metadata(installer, files[installer])
  files['latest-linux.yml'] = metadata(image, files[image], { extra: '    blockMapSize: 12\n' })
  change?.(files)
  for (const [name, content] of Object.entries(files)) if (content !== null) await writeFile(join(directory, name), content)
  return directory
}

const options = { version: '0.1.22', required: ['latest.yml', 'latest-linux.yml'] }
const run = (directory, ...more) => spawnSync(process.execPath, [script, directory, '--version', '0.1.22', '--require', 'latest.yml', '--require', 'latest-linux.yml', ...more], { encoding: 'utf8' })

test('metadata written by the build is read and anything else is rejected', () => {
  const data = parseMetadata(metadata(installer, Buffer.from('x'), { extra: '    isAdminRightsRequired: true\n' }))
  assert.equal(data.version, '0.1.22')
  assert.equal(data.path, installer)
  assert.equal(data.releaseDate, '2026-11-30T10:00:00.000Z')
  assert.deepEqual(data.files, [{ url: installer, sha512: digest(Buffer.from('x')), size: '1', isAdminRightsRequired: 'true' }])
  assert.deepEqual(parseMetadata('version: 0.1.22\r\nfiles:\r\n  - url: "a.exe"\r\n    size: 1\r\n').files, [{ url: 'a.exe', size: '1' }])
  assert.throws(() => parseMetadata('version: 0.1.22\n  url: stray\n'), /Unexpected line/)
  assert.throws(() => parseMetadata('files: [a, b]\n'), /not a list/)
  assert.throws(() => parseMetadata('<html>Not Found</html>\n'), /Unexpected line/)
})

test('a release whose metadata matches its files passes', async t => {
  const directory = await release(t)
  const result = await checkDirectory(directory, options)
  assert.deepEqual(result.problems, [])
  assert.deepEqual(result.manifests, ['latest-linux.yml', 'latest.yml'])
  assert.deepEqual(result.checked.map(item => item.file), [image, installer])
  const cli = run(directory)
  assert.equal(cli.status, 0, cli.stderr)
  assert.match(cli.stdout, /Update metadata matches the files for latest-linux\.yml, latest\.yml\./)
})

test('an installer renamed after packaging fails', async t => {
  const directory = await release(t)
  await rename(join(directory, installer), join(directory, 'OpenGTM-Setup-0.1.22.exe'))
  const { problems } = await checkDirectory(directory, options)
  assert.deepEqual(problems, [
    'latest.yml: names ' + installer + ', which is not among the files'
  ])
  const cli = run(directory)
  assert.equal(cli.status, 1)
  assert.match(cli.stderr, /Update metadata problem: latest\.yml: names OpenGTM-0\.1\.22-Windows-x64\.exe, which is not among the files/)
})

test('an installer rebuilt or re-signed after packaging fails on its digest and size', async t => {
  const sameSize = await release(t, files => { files[installer] = Buffer.from('windows INSTALLER') })
  const first = await checkDirectory(sameSize, options)
  assert.equal(first.problems.length, 1)
  assert.match(first.problems[0], /^latest\.yml: OpenGTM-0\.1\.22-Windows-x64\.exe has SHA-512 .+, the metadata says .+/)
  assert.equal(run(sameSize).status, 1)

  const longer = await release(t, files => { files[image] = Buffer.from('linux image, signed again') })
  const second = await checkDirectory(longer, options)
  assert.equal(second.problems.length, 2)
  assert.match(second.problems[0], /^latest-linux\.yml: OpenGTM-0\.1\.22-Linux-x86_64\.AppImage is 25 bytes, the metadata says 11$/)
  assert.match(second.problems[1], /^latest-linux\.yml: .+ has SHA-512 /)
})

test('missing, stale or inconsistent metadata fails', async t => {
  const missing = await release(t, files => { files['latest-linux.yml'] = null })
  assert.deepEqual((await checkDirectory(missing, options)).problems, ['latest-linux.yml is missing'])
  assert.equal(run(missing).status, 1)

  const stale = await release(t, files => { files['latest.yml'] = metadata(installer, files[installer], { version: '0.1.21' }) })
  assert.deepEqual((await checkDirectory(stale, options)).problems, ['latest.yml: describes version 0.1.21, expected 0.1.22'])

  const otherVersion = await release(t, files => {
    files['OpenGTM-0.1.21-Windows-x64.exe'] = files[installer]
    files['latest.yml'] = metadata('OpenGTM-0.1.21-Windows-x64.exe', files[installer])
  })
  assert.deepEqual((await checkDirectory(otherVersion, options)).problems, ['latest.yml: OpenGTM-0.1.21-Windows-x64.exe does not carry version 0.1.22'])

  const topLevel = await release(t, files => { files['latest.yml'] = files['latest.yml'].replace(/\nsha512: .+\n/, '\nsha512: AAAA\n') })
  assert.deepEqual((await checkDirectory(topLevel, options)).problems, ['latest.yml: the top-level sha512 differs from the one listed for ' + installer])

  const path = await release(t, files => { files['latest.yml'] = files['latest.yml'].replace('\npath: ' + installer, '\npath: other.exe') })
  assert.deepEqual((await checkDirectory(path, options)).problems, ['latest.yml: "path" is "other.exe", which is not one of its files'])

  const traversal = await release(t, files => { files['latest.yml'] = files['latest.yml'].replaceAll(installer, '../' + installer) })
  assert.match((await checkDirectory(traversal, options)).problems[0], /which is not a plain file name/)

  const empty = await release(t, files => { files['latest.yml'] = 'version: 0.1.22\nfiles:\npath: x\nsha512: y\n' })
  assert.match((await checkDirectory(empty, options)).problems.join('\n'), /latest\.yml: lists no files/)

  const garbage = await release(t, files => { files['latest.yml'] = '<html>Not Found</html>\n' })
  assert.match((await checkDirectory(garbage, options)).problems[0], /^latest\.yml: Unexpected line/)
})

test('metadata left behind for a platform that links to the release is still checked', async t => {
  // The Mac ZIPs are rebuilt after signing, so a latest-mac.yml that reached the release would be stale.
  const directory = await release(t, files => { files['latest-mac.yml'] = metadata('OpenGTM-0.1.22-macOS-arm64.zip', Buffer.from('before signing')) })
  const { problems } = await checkDirectory(directory, options)
  assert.equal(problems.length, 2)
  assert.match(problems[0], /^latest-mac\.yml: OpenGTM-0\.1\.22-macOS-arm64\.zip is 3 bytes, the metadata says 14$/)
})

test('files without metadata pass unless metadata is required, and bad arguments are reported', async t => {
  const mobile = await release(t, files => { files['latest.yml'] = null; files['latest-linux.yml'] = null })
  assert.deepEqual(await checkDirectory(mobile, { version: '0.1.22' }), { manifests: [], checked: [], problems: [] })
  const cli = spawnSync(process.execPath, [script, mobile, '--version', '0.1.22'], { encoding: 'utf8' })
  assert.equal(cli.status, 0)
  assert.match(cli.stdout, /No update metadata/)
  assert.equal(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status, 2)
  assert.equal(spawnSync(process.execPath, [script, mobile, '--require'], { encoding: 'utf8' }).status, 2)
  assert.equal(spawnSync(process.execPath, [script, join(mobile, 'absent')], { encoding: 'utf8' }).status, 2)
})
