// Run after npm run build:ui. No engine, clipboard access, or server needed.
const assert = require('node:assert/strict')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { _electron } = require('../../web/node_modules/playwright')

async function run() {
  const profile = await mkdtemp(path.join(tmpdir(), 'opengtm-cleaner-'))
  const app = await _electron.launch({
    executablePath: require('electron'), args: [path.resolve(__dirname, '..'), '--user-data-dir=' + profile]
  })
  try {
    const launcher = await app.firstWindow()
    const external = []
    app.context().on('request', req => {
      if (/^(https?|wss?):/.test(req.url())) external.push(req.url())
    })
    const next = app.waitForEvent('window')
    await launcher.getByRole('button', { name: /Clean CSV/ }).click()
    const tool = await next
    tool.setDefaultTimeout(7000)
    const input = tool.getByLabel('Company list')
    const button = name => tool.getByRole('button', { name })
    const data = 'Name\tSite\nAmazon\thttps://www.amazon.com/a\nOther\tAMAZON.COM\nBlank\tbad\n=SUM(0)\tshop.amazon.com'
    await input.setInputFiles({ name: 'contacts.tsv', mimeType: 'text/tab-separated-values', buffer: Buffer.from(data) })
    await tool.getByLabel('Website column').selectOption('1')
    await button(/Duplicate · 1/).click()
    assert.equal(await tool.locator('tbody tr').count(), 1)
    assert.match(await tool.locator('tbody').innerText(), /Duplicate → #1/)
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items.find(item => item.label === 'Clean CSV').click())
    assert.equal(app.windows().length, 2)
    for (const [label, suffix, total] of [[/Save unique/, 'unique', 2], [/Full report/, 'report', 4]]) {
      const filename = path.join(profile, suffix + '.csv')
      await app.evaluate(({ session }, dest) => {
        globalThis.downloadComplete = new Promise(resolve => {
          const timer = setTimeout(() => resolve('timeout'), 7000)
          session.defaultSession.once('will-download', (_event, item) => {
            item.setSavePath(dest)
            item.once('done', (_event, state) => {
              clearTimeout(timer)
              resolve(state)
            })
          })
        })
      }, filename)
      await button(label).click()
      assert.equal(await app.evaluate(() => globalThis.downloadComplete), 'completed')
      const csv = await readFile(filename, 'utf8')
      assert.equal(csv.trim().split('\n').length, total + 1)
      assert.match(csv, /fortune.com\/company\/amazon-com/)
      assert.match(csv, /"'=SUM\(0\)"/)
      assert.equal(csv.includes('Duplicate'), suffix === 'report')
    }
    await input.setInputFiles({ name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('Company,Company\nA,B') })
    await tool.getByRole('alert').waitFor()
    assert.equal(await button(/Save unique/).count(), 0)
    assert.equal(await tool.locator('tbody').count(), 0)
    await button('Try sample').click()
    await button(/Save unique · 4/).waitFor()
    await button('Clear').click()
    assert.equal(await tool.locator('tbody').count(), 0)
    await launcher.getByRole('heading', { name: 'Open a workspace' }).waitFor()
    assert.deepEqual(external, [])
    console.log('Offline CSV: isolated window, mapping, deduplication, both exports, invalid replacement, sample and clear passed.')
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 3 })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
