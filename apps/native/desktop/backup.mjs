import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { link, open, rm } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { maintenanceProcess } from './engine.mjs'

const marker = Buffer.from('OGTMBK01')
async function control(action, maintenance) {
  const proc = await maintenance(action)
  const done = new Promise((resolve, reject) => {
    proc.on('error', reject)
    proc.on('close', code => code === 0 ? resolve() : reject(new Error('Engine maintenance failed (' + code + ')')))
  })
  return { proc, done }
}

export async function backup(file, password, maintenance = maintenanceProcess) {
  const salt = randomBytes(16), iv = randomBytes(12)
  const head = Buffer.concat([marker, salt, iv])
  const cipher = createCipheriv('aes-256-gcm', scryptSync(password, salt, 32), iv)
  cipher.setAAD(head)
  const tmp = file + '.' + randomBytes(8).toString('hex') + '.partial'
  const handle = await open(tmp, 'wx', 0o600)
  try {
    await handle.write(head)
    const { proc, done } = await control('backup', maintenance)
    proc.stdin.end()
    await Promise.all([done, pipeline(proc.stdout, cipher, createWriteStream(tmp, { flags: 'a' }))])
    await handle.write(cipher.getAuthTag(), 0, 16, (await handle.stat()).size)
    await handle.sync()
    await handle.close()
    await link(tmp, file)
  } finally { await handle.close(); await rm(tmp, { force: true }) }
}

export async function restore(file, password, maintenance = maintenanceProcess) {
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
    const { proc, done } = await control('restore', maintenance)
    proc.stdout.resume()
    // When the engine refuses the restore it exits before reading everything. Report its refusal,
    // not the broken pipe that follows.
    const [engine, sent] = await Promise.allSettled([done, pipeline(...read(), proc.stdin)])
    if (engine.status === 'rejected') throw engine.reason
    if (sent.status === 'rejected') throw sent.reason
  // A stream that fails part-way has already closed the descriptor.
  } finally { await input.close().catch(() => {}) }
}
