import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { link, open, rm } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { distro } from './engine.mjs'

const marker = Buffer.from('OGTMBK01')
function control(action) {
  const exe = join(process.env.SystemRoot || 'C:/Windows', 'System32', 'wsl.exe')
  const proc = spawn(exe, ['-d', distro, '-u', 'root', '--exec', '/usr/local/bin/python',
    '/opt/opengtm/maintenance.py', action], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  const done = new Promise((resolve, reject) => {
    proc.on('error', reject)
    proc.on('close', code => code === 0 ? resolve() : reject(new Error('Engine maintenance failed (' + code + ')')))
  })
  return { proc, done }
}

export async function backup(file, password) {
  const salt = randomBytes(16), iv = randomBytes(12)
  const head = Buffer.concat([marker, salt, iv])
  const cipher = createCipheriv('aes-256-gcm', scryptSync(password, salt, 32), iv)
  cipher.setAAD(head)
  const tmp = file + '.' + randomBytes(8).toString('hex') + '.partial'
  const handle = await open(tmp, 'wx', 0o600)
  try {
    await handle.write(head)
    const { proc, done } = control('backup')
    proc.stdin.end()
    await Promise.all([done, pipeline(proc.stdout, cipher, createWriteStream(tmp, { flags: 'a' }))])
    await handle.write(cipher.getAuthTag(), 0, 16, (await handle.stat()).size)
    await handle.sync()
    await handle.close()
    await link(tmp, file)
  } finally { await handle.close(); await rm(tmp, { force: true }) }
}

export async function restore(file, password) {
  const input = await open(file, 'r')
  try {
    const end = (await input.stat()).size - 17
    if (end < 36) throw new Error('Invalid backup.')
    const head = Buffer.alloc(36), tag = Buffer.alloc(16)
    await input.read(head, 0, 36, 0); await input.read(tag, 0, 16, end + 1)
    if (!head.subarray(0, 8).equals(marker)) throw new Error('Unsupported backup format.')
    const key = scryptSync(password, head.subarray(8, 24), 32)
    function read() {
      const decrypt = createDecipheriv('aes-256-gcm', key, head.subarray(24))
      decrypt.setAAD(head); decrypt.setAuthTag(tag)
      return [createReadStream(file, { fd: input.fd, autoClose: false, start: 36, end }), decrypt]
    }
    await pipeline(...read(), new Writable({ write(_chunk, _enc, cb) { cb() } }))
    const { proc, done } = control('restore')
    proc.stdout.resume()
    await Promise.all([done, pipeline(...read(), proc.stdin)])
  } finally { await input.close() }
}
