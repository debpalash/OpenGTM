// Compares each latest*.yml in a directory with the files beside it. An installed app downloads the file that the
// metadata names from the release and refuses it unless its size and SHA-512 digest match, so a file renamed,
// rebuilt or re-signed after packaging has to fail here instead of shipping an update nobody can install.
//
//   node scripts/check-update-metadata.mjs <directory> [--version 1.2.3] [--require latest.yml]...
import { createHash } from 'node:crypto'
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function scalar(text) {
  const value = text.trim()
  const quoted = /^'(.*)'$/.exec(value) || /^"(.*)"$/.exec(value)
  return quoted ? quoted[1] : value
}

// electron-builder writes a flat mapping with one list of mappings under "files". Anything else is rejected.
export function parseMetadata(text) {
  const result = { files: [] }
  let entry = null
  let inFiles = false
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const top = /^([A-Za-z0-9]+):(.*)$/.exec(line)
    if (top) {
      inFiles = top[1] === 'files'
      entry = null
      if (inFiles) {
        if (top[2].trim()) throw new Error('"files" is not a list')
      } else result[top[1]] = scalar(top[2])
      continue
    }
    const item = /^\s+(-\s+)?([A-Za-z0-9]+):(.*)$/.exec(line)
    if (!item || !inFiles || (!item[1] && !entry)) throw new Error('Unexpected line: ' + line)
    if (item[1]) result.files.push(entry = {})
    entry[item[2]] = scalar(item[3])
  }
  return result
}

function sha512(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    createReadStream(path).on('error', reject).on('data', chunk => hash.update(chunk)).on('end', () => resolve(hash.digest('base64')))
  })
}

// Returns the checked files and every problem found. An empty problem list means the release can be installed.
export async function checkDirectory(directory, { version, required = [] } = {}) {
  const problems = []
  const checked = []
  const names = readdirSync(directory)
  const manifests = names.filter(name => /^latest.*\.yml$/.test(name)).sort()
  for (const name of required) if (!manifests.includes(name)) problems.push(name + ' is missing')
  for (const manifest of manifests) {
    const fail = message => problems.push(manifest + ': ' + message)
    let data
    try {
      data = parseMetadata(readFileSync(join(directory, manifest), 'utf8'))
    } catch (error) {
      fail(error.message)
      continue
    }
    if (version && data.version !== version) fail('describes version ' + data.version + ', expected ' + version)
    if (!data.files.length) fail('lists no files')
    for (const file of data.files) {
      const url = file.url
      if (typeof url !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(url)) {
        fail('names ' + JSON.stringify(url) + ', which is not a plain file name')
        continue
      }
      // GitHub serves release assets under their exact names, so the comparison is case-sensitive everywhere.
      if (!names.includes(url)) {
        fail('names ' + url + ', which is not among the files')
        continue
      }
      if (version && !url.includes('-' + version + '-')) fail(url + ' does not carry version ' + version)
      const path = join(directory, url)
      const size = statSync(path).size
      if (!/^\d+$/.test(file.size ?? '') || Number(file.size) !== size) fail(url + ' is ' + size + ' bytes, the metadata says ' + file.size)
      const digest = await sha512(path)
      if (file.sha512 !== digest) fail(url + ' has SHA-512 ' + digest + ', the metadata says ' + file.sha512)
      checked.push({ manifest, file: url, size, sha512: digest })
    }
    // Older clients read the top-level pair instead of the list.
    const first = data.files.find(file => file.url === data.path)
    if (!first) fail('"path" is ' + JSON.stringify(data.path) + ', which is not one of its files')
    else if (first.sha512 !== data.sha512) fail('the top-level sha512 differs from the one listed for ' + data.path)
  }
  return { manifests, checked, problems }
}

async function main(args) {
  const required = []
  let directory
  let version
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--version') version = args[++i]
    else if (args[i] === '--require') required.push(args[++i])
    else if (directory === undefined && !args[i].startsWith('--')) directory = args[i]
    else throw new Error('Unexpected argument ' + args[i])
  }
  if (!directory || required.includes(undefined) || (args.includes('--version') && !version)) {
    throw new Error('Usage: check-update-metadata.mjs <directory> [--version 1.2.3] [--require latest.yml]...')
  }
  const { manifests, checked, problems } = await checkDirectory(directory, { version, required })
  for (const item of checked) console.log(item.manifest + ' -> ' + item.file + ' (' + item.size + ' bytes, sha512 ' + item.sha512 + ')')
  if (problems.length) {
    for (const problem of problems) console.error('Update metadata problem: ' + problem)
    return 1
  }
  console.log(manifests.length ? 'Update metadata matches the files for ' + manifests.join(', ') + '.' : 'No update metadata in ' + directory + '.')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code }, error => {
    console.error(error.message)
    process.exitCode = 2
  })
}
