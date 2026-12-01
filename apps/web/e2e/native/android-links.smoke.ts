/**
 * Deep links and pairing on a real Android device or emulator, end to end: the
 * operating system resolves the link to the installed debug app, and the app's webview is
 * then driven over its DevTools socket. The server is the stand-in from
 * backend.ts on this computer, reached from the device through `adb reverse`.
 *
 *   bun e2e/native/android-links.smoke.ts [--serial emulator-5554] [--apk path] [--app-link-host gtm.example.org]
 *
 * Needs adb (on PATH or under ANDROID_HOME) and one device with a debug build of
 * the app; webview debugging is on in debug builds. With --app-link-host the APK
 * must have been built with that host (-PopengtmAppLinkHosts); the domain is
 * approved with `pm set-app-links` instead of being verified against a live
 * assetlinks.json. This clears the app's data on the device.
 */
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { startBackend, USER } from "./backend"

const APP = "dev.opengtm.mobile"
const WAIT_MS = 30_000
const args = process.argv.slice(2)
const option = (name: string) => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1] }
const serial = option("--serial")
const apk = option("--apk")
const appLinkHost = option("--app-link-host")
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
const bundled = sdk ? join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb") : ""
const adbPath = bundled && existsSync(bundled) ? bundled : "adb"

function adb(...command: string[]): string {
  const run = spawnSync(adbPath, [...(serial ? ["-s", serial] : []), ...command], { encoding: "utf8" })
  if (run.status !== 0) throw new Error(`adb ${command.join(" ")}: ${run.stderr || run.stdout}`)
  return run.stdout
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
// `adb shell` joins its arguments into one device-side command line, so the URL is quoted for that shell.
const view = (url: string) => adb("shell", `am start -W -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d '${url}'`)
const step = (text: string) => console.log(`ok  ${text}`)

/** The app's page, over the DevTools socket its webview opens in debug builds. */
interface AppPage { evaluate<T>(expression: string): Promise<T>; close(): void }
interface Answer { id: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } } } }

async function appPage(port: number): Promise<AppPage> {
  const deadline = Date.now() + WAIT_MS
  while (Date.now() < deadline) {
    const pid = adb("shell", `pidof ${APP} || true`).trim().split(/\s+/)[0]
    const socket = pid && adb("shell", "cat /proc/net/unix").split("\n").map(line => line.trim().split(/\s+/).pop() ?? "")
      .find(name => name === `@webview_devtools_remote_${pid}`)
    if (socket) {
      adb("forward", `tcp:${port}`, `localabstract:${socket.slice(1)}`)
      const targets = await fetch(`http://127.0.0.1:${port}/json`).then(response => response.json()).catch(() => []) as { type: string; url: string; webSocketDebuggerUrl: string }[]
      const target = targets.find(candidate => candidate.type === "page" && candidate.url.startsWith("https://localhost"))
      if (target) {
        const ws = new WebSocket(target.webSocketDebuggerUrl)
        await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
        let calls = 0
        const waiting = new Map<number, (answer: Answer) => void>()
        ws.onmessage = event => {
          const answer = JSON.parse(String(event.data)) as Answer
          const settle = waiting.get(answer.id)
          waiting.delete(answer.id)
          if (typeof settle === "function") settle(answer)
        }
        return {
          close: () => ws.close(),
          evaluate<T>(expression: string) {
            const id = ++calls
            ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }))
            return new Promise<T>((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error(`The webview did not answer: ${expression.slice(0, 80)}`)), WAIT_MS)
              waiting.set(id, answer => {
                clearTimeout(timer)
                const failure = answer.result?.exceptionDetails
                if (failure) reject(new Error(failure.exception?.description ?? failure.text))
                else resolve(answer.result?.result?.value as T)
              })
            })
          }
        }
      }
    }
    await sleep(500)
  }
  throw new Error("The app's webview did not open a DevTools socket. Is this a debug build?")
}

async function until<T>(page: AppPage, expression: string, what: string): Promise<T> {
  const deadline = Date.now() + WAIT_MS
  while (Date.now() < deadline) {
    const value = await page.evaluate<T>(expression).catch(() => undefined)
    if (value) return value
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${what} (at ${await page.evaluate<string>("location.pathname + location.search").catch(() => "?")})`)
}

const dialogWith = (title: string) =>
  `[...document.querySelectorAll('[role="dialog"]')].map(node => node.innerText).find(text => text.includes(${JSON.stringify(title)}))`
const DIALOG = dialogWith("Open this server?")
const tab = (text: string) => `[...document.querySelectorAll('[role="tab"]')].some(node => node.textContent.trim() === ${JSON.stringify(text)})`
async function press(page: AppPage, scope: string, label: string) {
  const pressed = await page.evaluate<boolean>(`(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(scope + " button")})].find(node => node.textContent.trim() === ${JSON.stringify(label)})
    button?.click()
    return !!button
  })()`)
  if (!pressed) throw new Error(`There is no "${label}" button.`)
}
// React reads the value through the element's own setter.
async function fill(page: AppPage, label: string, value: string) {
  const filled = await page.evaluate<boolean>(`(() => {
    const field = [...document.querySelectorAll("label")].find(node => node.textContent.trim() === ${JSON.stringify(label)})
    const input = field && (field.control ?? document.getElementById(field.htmlFor))
    if (!input) return false
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event("input", { bubbles: true }))
    return true
  })()`)
  if (!filled) throw new Error(`There is no "${label}" field.`)
}

async function expectPath(page: AppPage, path: string, what: string) {
  await until(page, `location.pathname + location.search === ${JSON.stringify(path)} && !!document.getElementById("main-content")`, `${what} (${path})`)
  step(`${what}: ${path}`)
}

const backend = await startBackend(undefined, undefined, ["android"])
const backendPort = new URL(backend.origin).port
const devtools = 9300 + Math.floor(Math.random() * 500)
const link = (path: string) => `opengtm://open?server=${encodeURIComponent(backend.origin)}&path=${encodeURIComponent(path)}`
let page: AppPage | undefined
let failed = false
try {
  if (apk) adb("install", "-r", apk)
  adb("shell", `pm clear ${APP}`)
  adb("reverse", `tcp:${backendPort}`, `tcp:${backendPort}`)

  // Cold start from a link, with no server chosen: the app asks before it connects.
  const resolved = view(link("/agents/42"))
  if (!resolved.includes(`${APP}/`)) throw new Error(`The opengtm:// link did not resolve to ${APP}:\n${resolved}`)
  step("the operating system routes opengtm://open to the app")
  page = await appPage(devtools)
  const prompt = await until<string>(page, DIALOG, "the prompt for the link's server")
  if (backend.seen.length) throw new Error("The app contacted the server before the user agreed.")
  if (!prompt.includes("Open this server?") || !prompt.includes(backend.origin)) throw new Error(`The prompt does not name the server: ${prompt}`)
  step("cold start with no server: the app names the server and waits for the user")
  await press(page, '[role="dialog"]', "Open server")
  // The app reloads into the server: the same DevTools target, with a new document.
  await until(page, `location.pathname === "/login" && [...document.querySelectorAll("label")].some(node => node.textContent.trim() === "Username")`, "the sign-in page")
  await fill(page, "Username", USER.username)
  await fill(page, "Password", USER.password)
  await press(page, "form", "Sign in")
  await expectPath(page, "/agents/42", "after sign-in the link's screen opens")

  // Warm: the running app receives another link for the same server.
  const loaded = await page.evaluate<number>("performance.timeOrigin")
  view(link("/outreach?draft=d-1"))
  await expectPath(page, "/outreach?draft=d-1", "warm start opens the screen")
  if (await page.evaluate<number>("performance.timeOrigin") !== loaded) throw new Error("The app reloaded for a link to its own server.")

  // A link cannot reach a screen outside the allow-list.
  view(link("/settings?tab=governance"))
  await expectPath(page, "/overview", "a screen outside the allow-list opens home instead")

  // Notification settings are offered only when the build has a Firebase project; either way nothing crashes.
  const configured = await page.evaluate<boolean>("Capacitor.Plugins.PushSupport.status().then(status => status.configured)")
  await page.evaluate(`(() => { history.pushState({}, "", "/settings?tab=notifications"); dispatchEvent(new PopStateEvent("popstate")) })()`)
  await until(page, tab("AI Providers"), "the settings page")
  await sleep(2000)
  const offered = await page.evaluate<boolean>(tab("Notifications"))
  if (configured !== offered) throw new Error(`Firebase configured=${configured} but notification settings offered=${offered}`)
  step(`the shell reports push configured=${configured}; notification settings ${offered ? "offered" : "not offered"}`)

  // Cold start with a stored session (the real Keystore): straight to the screen, no sign-in.
  const mark = backend.seen.length
  page.close()
  adb("shell", `am force-stop ${APP}`)
  view(link("/agents/7"))
  page = await appPage(devtools)
  await expectPath(page, "/agents/7", "cold start with a stored session opens the screen")
  if (backend.since(mark, "POST", "/auth/token").length) throw new Error("The app asked for the password again.")
  step("no new sign-in was needed")

  // A link for another server never switches silently.
  view("opengtm://open?server=https%3A%2F%2Fother.example.org&path=%2Fagents%2F1")
  const other = await until<string>(page, DIALOG, "the prompt for another server")
  if (!/(?<![\w./-])https:\/\/other\.example\.org(?![\w.-])/.test(other) || !other.includes(backend.origin)) throw new Error(`The prompt does not name both servers: ${other}`)
  await press(page, '[role="dialog"]', "Cancel")
  await until(page, `!(${DIALOG})`, "the prompt to close")
  await expectPath(page, "/agents/7", "a link for another server waits for the user; cancelled, nothing changes")

  // A pairing link, as the camera app hands it over, on a phone that has no server and no session.
  page.close()
  adb("shell", `pm clear ${APP}`)
  const computer = backend.signInElsewhere("Chrome on Windows", "web")
  const shown = await backend.showCode(computer.access_token)
  const before = backend.seen.length
  const paired = view(`opengtm://pair?server=${encodeURIComponent(backend.origin)}&code=${shown.code}`)
  if (!paired.includes(`${APP}/`)) throw new Error(`The opengtm://pair link did not resolve to ${APP}:\n${paired}`)
  step("the operating system routes opengtm://pair to the app")
  page = await appPage(devtools)
  const confirm = await until<string>(page, dialogWith("Pair with a computer"), "the pairing confirmation")
  await sleep(1000)
  if (backend.seen.length !== before) throw new Error("The app contacted the server before the user agreed.")
  if (!confirm.includes(backend.origin)) throw new Error(`The confirmation does not name the server: ${confirm}`)
  await press(page, '[role="dialog"]', "Pair this phone")
  const digits = await until<string>(page, `document.querySelector('[data-testid="pairing-verification"]')?.textContent`, "the verification number")
  const claimed = await backend.pairing(computer.access_token, shown.id)
  if (claimed.verification_code !== digits.replace(" ", "")) throw new Error(`The phone shows ${digits}, the server ${claimed.verification_code}`)
  await backend.pairing(computer.access_token, shown.id, "approve")
  await until(page, `!!document.getElementById("main-content")`, "the signed-in app")
  step(`paired as "${claimed.device_label}" (${claimed.platform}) without a password`)

  // The paired session is in the real Keystore: it survives the app being stopped.
  const afterPairing = backend.seen.length
  page.close()
  adb("shell", `am force-stop ${APP}`)
  adb("shell", `am start -W -n ${APP}/.MainActivity`)
  page = await appPage(devtools)
  await until(page, `!!document.getElementById("main-content")`, "the signed-in app after a restart")
  await sleep(1000)
  if (backend.since(afterPairing, "POST", "/auth/token").length || backend.since(afterPairing, "POST", "/auth/pairing/claim").length) {
    throw new Error("The restarted app signed in or paired again.")
  }
  step("the paired session survives a restart")

  if (appLinkHost) {
    adb("shell", `pm set-app-links --package ${APP} 2 ${appLinkHost}`)
    const routed = view(`https://${appLinkHost}/agents/42`)
    if (!routed.includes(`${APP}/`)) throw new Error(`https://${appLinkHost}/agents/42 did not resolve to ${APP}:\n${routed}`)
    const asked = await until<string>(page, DIALOG, "the prompt for the app-link host")
    if (!asked.includes(`https://${appLinkHost}`)) throw new Error(`The prompt does not name the app-link host: ${asked}`)
    await press(page, '[role="dialog"]', "Cancel")
    step(`https://${appLinkHost}/agents/42 opens the app, which treats ${appLinkHost} as the server`)
    const elsewhere = view(`https://${appLinkHost}/settings`)
    if (elsewhere.includes(`${APP}/`)) throw new Error("A path outside the app-link list opened the app.")
    step("a path outside the app-link list is left to the browser")
  }
} catch (reason) {
  failed = true
  console.error(`FAILED ${reason instanceof Error ? reason.message : reason}`)
} finally {
  page?.close()
  try { adb("forward", "--remove", `tcp:${devtools}`) } catch { /* never forwarded */ }
  try { adb("reverse", "--remove", `tcp:${backendPort}`) } catch { /* never reversed */ }
  await backend.stop()
}
process.exit(failed ? 1 : 0)
