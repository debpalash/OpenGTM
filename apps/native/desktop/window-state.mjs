import { readFileSync, writeFileSync } from 'node:fs'

const offset = 32

function readState(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) }
  catch (error) {
    if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') console.warn('Cannot read window state:', error.code)
  }
}

function validBounds(bounds) {
  return bounds && Number.isSafeInteger(bounds.x) && Number.isSafeInteger(bounds.y) &&
    Number.isSafeInteger(bounds.width) && bounds.width > 0 && Number.isSafeInteger(bounds.height) && bounds.height > 0
}

function matchingArea(screen, bounds) {
  let best, overlap = 0
  for (const { workArea: area } of screen.getAllDisplays()) {
    const width = Math.min(area.x + area.width, bounds.x + bounds.width) - Math.max(area.x, bounds.x)
    const height = Math.min(area.y + area.height, bounds.y + bounds.height) - Math.max(area.y, bounds.y)
    if (width > 0 && height > 0 && width * height > overlap) {
      best = area
      overlap = width * height
    }
  }
  return best
}

export function nextWindowState(file, screen, windows, lastWindow) {
  const occupied = windows.map(win => win.getNormalBounds())
  const saved = occupied.length ? null : readState(file)
  const source = occupied[windows.indexOf(lastWindow)] ?? occupied[0] ?? saved?.bounds
  const bounds = validBounds(source) ? source : null
  const matched = bounds && matchingArea(screen, bounds)
  const area = matched || screen.getPrimaryDisplay().workArea
  // Leave room for a cascade even if the previous window filled the work area.
  const margin = occupied.length ? offset * 3 : 0
  const minWidth = Math.min(480, area.width)
  const width = Math.max(minWidth, Math.min(bounds?.width ?? 1320, area.width - margin))
  const height = Math.max(Math.min(320, area.height), Math.min(bounds?.height ?? 880, area.height - margin))
  const right = area.x + area.width - width
  const bottom = area.y + area.height - height
  let x = matched ? Math.max(area.x, Math.min(bounds.x, right)) : area.x + Math.floor((area.width - width) / 2)
  let y = matched ? Math.max(area.y, Math.min(bounds.y, bottom)) : area.y + Math.floor((area.height - height) / 2)
  for (let n = 0; n < occupied.length; n++) {
    // Wrap horizontally without also returning to the start of the same diagonal.
    if (x === right && x > area.x) x = area.x
    else {
      x = Math.min(x + offset, right)
      y = y === bottom ? area.y : Math.min(y + offset, bottom)
    }
    if (!occupied.some(other => other.x === x && other.y === y)) break
  }
  return { bounds: { x, y, width, height }, minWidth, maximized: !!bounds && saved?.maximized === true }
}

export function trackWindowState(file, win, maximized) {
  // On Windows a minimized window can report isMaximized() as false until restored.
  win.on('maximize', () => { maximized = true })
  win.on('unmaximize', () => { if (!win.isMinimized()) maximized = false })
  win.on('close', () => {
    const { x, y, width, height } = win.getNormalBounds()
    const bounds = { x, y, width, height }
    if (!validBounds(bounds)) return
    const state = { bounds, maximized: win.isMinimized() ? maximized : win.isMaximized() }
    try { writeFileSync(file, JSON.stringify(state)) }
    catch (error) { console.warn('Cannot save window state:', error.code) }
  })
  // Restore after the first paint; the initial native layout can reset an earlier maximize.
  if (maximized) win.once('ready-to-show', () => {
    win.maximize()
    win.show()
  })
}
