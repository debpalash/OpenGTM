import { expect, test } from "bun:test"
import { decideLink, formatDeepLink, linkRoute, notificationLink, parseDeepLink, parsePairLink, pendingLinkFor } from "../src/lib/deep-link"

test("a pairing link names a server and a code, over the custom scheme only", () => {
  const server = "https://gtm.example.org"
  const code = "ABCD0123JKMN"
  const pair = `opengtm://pair?server=${encodeURIComponent(server)}&code=${code}`
  expect(parsePairLink(pair)).toEqual({ server, code })
  expect(parsePairLink(`opengtm:pair?server=${server}&code=${code}`)).toEqual({ server, code })
  // It is not a link to a screen, and a link to a screen is not a pairing.
  expect(parseDeepLink(pair)).toBeNull()
  expect(parsePairLink(`opengtm://open?server=${server}&code=${code}`)).toBeNull()
  for (const url of [
    `https://gtm.example.org/pair?server=${server}&code=${code}`,
    `opengtm://user:pw@pair?server=${server}&code=${code}`,
    `opengtm://pair:99?server=${server}&code=${code}`,
    `opengtm://pair?server=http://gtm.example.org&code=${code}`,
    `opengtm://pair?server=https://gtm.example.org/elsewhere&code=${code}`,
    `opengtm://pair?server=${server}`,
    `opengtm://pair?code=${code}`,
    `${pair}&padding=${"a".repeat(3000)}`,
    "", null, undefined
  ]) expect(parsePairLink(url)).toBeNull()
})

// A link is untrusted: it may name a server and an allow-listed screen, nothing else.

const SERVER = "https://gtm.example.org"

test("the custom scheme names the server and the screen", () => {
  expect(parseDeepLink("opengtm://open?server=https%3A%2F%2Fgtm.example.org&path=%2Fagents%2F42"))
    .toEqual({ server: SERVER, path: "/agents/42" })
  expect(parseDeepLink(`opengtm://open?server=${encodeURIComponent(SERVER)}&path=${encodeURIComponent("/outreach?draft=3f2b6c1e-9a4d-4c55-8a0e-1d2f3a4b5c6d")}&workspace=ws-alpha`))
    .toEqual({ server: SERVER, path: "/outreach?draft=3f2b6c1e-9a4d-4c55-8a0e-1d2f3a4b5c6d", workspace: "ws-alpha" })
  // Reported without the slashes by some platforms.
  expect(parseDeepLink("opengtm:open?server=https://gtm.example.org")).toEqual({ server: SERVER, path: "/overview" })
})

test("a page of a server is a link to that server", () => {
  expect(parseDeepLink("https://gtm.example.org/agents/42")).toEqual({ server: SERVER, path: "/agents/42" })
  expect(parseDeepLink("https://gtm.example.org:8443/agents/?workspace=ws-alpha"))
    .toEqual({ server: "https://gtm.example.org:8443", path: "/agents", workspace: "ws-alpha" })
  expect(parseDeepLink("http://127.0.0.1:3000/notifications")).toEqual({ server: "http://127.0.0.1:3000", path: "/notifications" })
})

test("a shared link host names the server in the query, like the custom scheme", () => {
  expect(parseDeepLink("https://links.example.net/open?server=https://gtm.example.org&path=/agents/42"))
    .toEqual({ server: SERVER, path: "/agents/42" })
  // Without a server it is just a page of links.example.net.
  expect(parseDeepLink("https://links.example.net/open")).toEqual({ server: "https://links.example.net", path: "/overview" })
})

test("a link formats to the custom scheme and parses back", () => {
  const link = { server: SERVER, path: "/outreach?draft=3f2b6c1e-9a4d-4c55-8a0e-1d2f3a4b5c6d", workspace: "ws-alpha" }
  expect(parseDeepLink(formatDeepLink(link))).toEqual(link)
})

test("the server must be an origin the app could connect to", () => {
  for (const url of [
    "opengtm://open?path=/agents",                                        // no server
    "opengtm://open?server=http://gtm.example.org&path=/agents",          // plain HTTP off this device
    "opengtm://open?server=https://user:pw@gtm.example.org&path=/agents", // credentials
    "opengtm://open?server=https://gtm.example.org/elsewhere",            // not an origin
    "opengtm://open?server=javascript:alert(1)",
    "opengtm://open?server=file:///etc/passwd",
    "opengtm://other?server=https://gtm.example.org",                     // not the open host
    "opengtm://send?server=https://gtm.example.org&path=/outreach",
    "http://gtm.example.org/agents",
    "https://user:pw@gtm.example.org/agents",
    "ftp://gtm.example.org/agents",
    "javascript:alert(1)",
    "not a url", "", null, undefined,
    "opengtm://open?server=https://gtm.example.org&path=/" + "a".repeat(3000)
  ]) expect(parseDeepLink(url)).toBeNull()
})

test("only allow-listed screens open; anything else opens the server's home", () => {
  for (const path of ["/overview", "/agents", "/agents/42", "/agents/job_7-b", "/outreach", "/workbooks/wb-1", "/signals", "/notifications"]) {
    expect(linkRoute(path)).toBe(path)
  }
  expect(linkRoute("/agents/")).toBe("/agents")
  for (const path of [
    "/settings", "/settings?tab=governance", "/leads/5", "/automations", "/agency", "/login", "/setup", "/connections",
    "/api/jobs/42/cancel", "/auth/token", "/agents/42/retry", "/agents/42/../../settings", "/agents/%2e%2e/settings",
    "/agents/a b", "//evil.example/agents", "/\\evil.example", "agents", "https://evil.example/agents", "/agents/" + "9".repeat(65), ""
  ]) expect(linkRoute(path)).toBeNull()
  expect(parseDeepLink("https://gtm.example.org/settings?tab=governance")).toEqual({ server: SERVER, path: "/overview" })
  expect(parseDeepLink("opengtm://open?server=https://gtm.example.org&path=//evil.example/agents")).toEqual({ server: SERVER, path: "/overview" })
})

test("a link cannot pre-fill or trigger what a screen reads from its address", () => {
  // Outreach opens a draft creator for ?company=...; a link may only name an existing draft.
  expect(linkRoute("/outreach?company=c1&workspace=ws-alpha")).toBe("/outreach")
  expect(linkRoute("/outreach?draft=d-1&company=c1&send=1#send")).toBe("/outreach?draft=d-1")
  expect(linkRoute("/outreach?draft=../../x")).toBe("/outreach")
  expect(linkRoute("/agents/42?action=cancel")).toBe("/agents/42")
  expect(linkRoute("/agents?status=failed")).toBe("/agents")
  expect(parseDeepLink("opengtm://open?server=https://gtm.example.org&path=/agents&workspace=../x")).toEqual({ server: SERVER, path: "/agents" })
})

test("a link for the connected server opens; any other server needs the user's confirmation", () => {
  const link = parseDeepLink("https://gtm.example.org/agents/42")!
  expect(decideLink(link, SERVER, [SERVER])).toEqual({ action: "open", link })
  // Connected elsewhere: never switched silently, even to a server used before.
  expect(decideLink(link, "https://other.example.org", [SERVER, "https://other.example.org"]))
    .toEqual({ action: "confirm", link, known: true, current: "https://other.example.org" })
  expect(decideLink(link, "https://other.example.org", ["https://other.example.org"]))
    .toEqual({ action: "confirm", link, known: false, current: "https://other.example.org" })
  // No server open yet.
  expect(decideLink(link, null, [])).toEqual({ action: "confirm", link, known: false, current: null })
  // The origin is compared exactly: another port or a lookalike is another server.
  expect(decideLink(parseDeepLink("https://gtm.example.org:8443/agents")!, SERVER, [SERVER]).action).toBe("confirm")
  expect(decideLink(parseDeepLink("https://gtm.example.org.evil.example/agents")!, SERVER, [SERVER]).action).toBe("confirm")
})

test("a tapped notification goes through the same checks", () => {
  expect(notificationLink({ event: "run.failed", server: SERVER, path: "/agents/42", workspace: "ws-alpha" }))
    .toEqual({ server: SERVER, path: "/agents/42", workspace: "ws-alpha" })
  expect(notificationLink({ server: SERVER, path: "/api/jobs/42/cancel" })).toBeNull()
  expect(notificationLink({ server: "http://gtm.example.org", path: "/agents/42" })).toBeNull()
  expect(notificationLink({ path: "/agents/42" })).toBeNull()
  expect(notificationLink(null)).toBeNull()
  expect(notificationLink("opengtm://open")).toBeNull()
})

test("a confirmed link is used only by the server it was confirmed for", () => {
  const saved = JSON.stringify({ server: SERVER, path: "/agents/42", workspace: "ws-alpha" })
  expect(pendingLinkFor(saved, SERVER)).toEqual({ server: SERVER, path: "/agents/42", workspace: "ws-alpha" })
  expect(pendingLinkFor(saved, "https://other.example.org")).toBeNull()
  expect(pendingLinkFor(saved, null)).toBeNull()
  expect(pendingLinkFor(JSON.stringify({ server: SERVER, path: "/settings" }), SERVER)).toBeNull()
  expect(pendingLinkFor("{", SERVER)).toBeNull()
  expect(pendingLinkFor(null, SERVER)).toBeNull()
})
