import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nextWindowState, trackWindowState } from '../desktop/window-state.mjs'

function profile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'opengtm-bounds-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'window-state.json')
}

function displays(primary, ...others) {
  return {
    getPrimaryDisplay: () => ({ workArea: primary }),
    getAllDisplays: () => [primary, ...others].map(workArea => ({ workArea }))
  }
}

const primary = { x: 0, y: 24, width: 1600, height: 920 }
const left = { x: -1280, y: -100, width: 1280, height: 800 }

test('restore on the display with the most overlap, keeping the title bar and edges in its work area', t => {
  const file = profile(t)
  const bounds = { x: -700, y: -200, width: 960, height: 750 }
  writeFileSync(file, JSON.stringify({ bounds, maximized: true }))
  const restored = nextWindowState(file, displays(primary, left), [])
  assert.deepEqual(restored.bounds, { x: -960, y: -100, width: 960, height: 750 })
  assert.equal(restored.maximized, true)
})

test('center on the primary display after unplugging a monitor and shrink for a smaller screen', t => {
  const file = profile(t)
  const bounds = { x: -1200, y: 25, width: 900, height: 600 }
  writeFileSync(file, JSON.stringify({ bounds }))
  assert.deepEqual(nextWindowState(file, displays(primary, left), []).bounds, bounds)
  assert.deepEqual(nextWindowState(file, displays(primary), []).bounds, { ...bounds, x: 350, y: 184 })
  const compact = { x: 45, y: 25, width: 440, height: 520 }
  const restored = nextWindowState(file, displays(compact), [])
  assert.deepEqual(restored.bounds, compact)
  assert.ok(restored.minWidth <= compact.width)
})

test('ignore truncated or invalid geometry rather than opening a broken or maximized window', t => {
  const file = profile(t)
  const screen = displays(primary)
  const fresh = nextWindowState(file, screen, [])
  assert.equal(fresh.maximized, false)
  for (const value of ['{', 'null', '{"bounds":{"x":"40","y":20,"width":820,"height":600},"maximized":true}',
    '{"bounds":{"x":0,"y":0,"width":0,"height":600},"maximized":true}']) {
    writeFileSync(file, value)
    assert.deepEqual(nextWindowState(file, screen, []), fresh)
  }
})

test('cascade from the last active window, not disk, even at a work area boundary', t => {
  const file = profile(t)
  writeFileSync(file, JSON.stringify({ bounds: primary, maximized: true }))
  const screen = displays(primary, left)
  const active = { getNormalBounds: () => left }
  const windows = [{ getNormalBounds: () => primary }, active]
  for (let n = 0; n < 5; n++) {
    const { bounds, maximized } = nextWindowState(file, screen, windows, active)
    assert.equal(maximized, false)
    assert.ok(bounds.x >= left.x && bounds.x + bounds.width <= left.x + left.width)
    assert.ok(bounds.y >= left.y && bounds.y + bounds.height <= left.y + left.height)
    for (const win of windows) {
      const other = win.getNormalBounds()
      assert.ok(bounds.x !== other.x || bounds.y !== other.y)
    }
    windows.push({ getNormalBounds: () => bounds })
  }
})

test('close while minimized saves only normal bounds and the previous maximize state', t => {
  const file = profile(t)
  const bounds = { x: 42, y: 60, width: 1000, height: 620 }
  const win = new EventEmitter()
  let maximized = false, minimized = false
  win.getNormalBounds = () => ({ ...bounds, title: 'Private workspace' })
  win.maximize = () => { maximized = true; win.emit('maximize') }
  win.isMinimized = () => minimized
  win.isMaximized = () => maximized && !minimized
  let visible = false
  win.show = () => { visible = true }
  trackWindowState(file, win, true)
  win.emit('ready-to-show')
  assert.equal(visible, true)
  assert.equal(maximized, true)
  minimized = true
  win.emit('unmaximize')
  assert.equal(existsSync(file), false)
  win.emit('close')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { bounds, maximized: true })

  // A tray close can be followed by restoring, unmaximizing, and closing again.
  minimized = false
  maximized = false
  win.emit('unmaximize')
  minimized = true
  win.emit('close')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { bounds, maximized: false })
})
