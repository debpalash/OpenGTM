import { expect, spyOn, test } from "bun:test"
import { ACTIVE_CONNECTION, mobileSession, openMobileSession, savedConnection, startMobileSession } from "../src/lib/mobile-session"
import { fakeStore } from "./native-build/mobile-shell"

// The phone keeps one session per server in the OS credential store. It is read
// once at launch and served from memory, with every change written through.

const KEY = "yupcha_token:https://gtm.example.org"
const session = { token: "access-1", refresh: "refresh-1", loginId: "login-1" }

test("a stored session is available synchronously after launch", async () => {
  const vault = await openMobileSession(fakeStore({ [KEY]: JSON.stringify(session) }), KEY)
  expect(vault.read()).toEqual(session)
})

test("each server has its own entry", async () => {
  const store = fakeStore({ [KEY]: JSON.stringify(session) })
  const other = await openMobileSession(store, "yupcha_token:https://other.example.org")
  expect(other.read()).toBeNull()
  other.write({ token: "b", refresh: "rb", loginId: "l2" })
  await other.settled()
  expect(JSON.parse(store.values.get(KEY)!)).toEqual(session)
  expect(JSON.parse(store.values.get("yupcha_token:https://other.example.org")!).refresh).toBe("rb")
})

test("damaged or foreign entries are treated as signed out", async () => {
  for (const raw of ["", "not json", "null", "[]", '{"token":5,"loginId":"x"}', '{"token":"only-a-token"}']) {
    expect((await openMobileSession(fakeStore({ [KEY]: raw }), KEY)).read()).toBeNull()
  }
})

test("a credential store that fails to read starts signed out instead of blocking launch", async () => {
  const store = fakeStore()
  store.get = async () => { throw new Error("keystore key invalidated") }
  expect((await openMobileSession(store, KEY)).read()).toBeNull()
  expect(await savedConnection(store)).toBeNull()
})

test("sign-in and renewal write the refresh token through to the store", async () => {
  const store = fakeStore()
  const vault = await openMobileSession(store, KEY)
  vault.write(session)
  expect(vault.read()).toEqual(session)
  vault.write({ ...session, token: "access-2", refresh: "refresh-2" })
  await vault.settled()
  expect(JSON.parse(store.values.get(KEY)!)).toEqual({ ...session, token: "access-2", refresh: "refresh-2" })
})

test("sign-out removes the stored session even when it follows a save immediately", async () => {
  const store = fakeStore()
  const vault = await openMobileSession(store, KEY)
  vault.write(session)
  vault.clear()
  expect(vault.read()).toBeNull()
  await vault.settled()
  expect(store.values.has(KEY)).toBe(false)
  expect(store.log).toEqual([`set ${KEY}`, `remove ${KEY}`])
})

test("switching server removes both the session and the remembered server", async () => {
  const store = fakeStore({ [KEY]: JSON.stringify(session), [ACTIVE_CONNECTION]: "https://gtm.example.org" })
  const vault = await openMobileSession(store, KEY)
  await vault.forget()
  expect(vault.read()).toBeNull()
  expect([...store.values.keys()]).toEqual([])
})

test("a failed write keeps the session for this launch and later writes still run", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {})
  try {
    const store = fakeStore()
    const vault = await openMobileSession(store, KEY)
    store.failWrites = true
    vault.write(session)
    await vault.settled()
    expect(vault.read()).toEqual(session)
    expect(store.values.has(KEY)).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
    store.failWrites = false
    vault.write({ ...session, token: "access-2" })
    await vault.settled()
    expect(JSON.parse(store.values.get(KEY)!).token).toBe("access-2")
  } finally { warn.mockRestore() }
})

test("pairing stores a session for any server, and reports a store that refuses it", async () => {
  const other = "yupcha_token:https://other.example.org"
  const store = fakeStore()
  const vault = await openMobileSession(store, KEY)
  expect(await vault.readFor(other)).toBeNull()
  await vault.storeFor(other, { ...session, token: "paired" })
  expect(await vault.readFor(other)).toEqual({ ...session, token: "paired" })
  expect(vault.read()).toBeNull()
  // For the connected server the session is served at once.
  await vault.storeFor(KEY, session)
  expect(vault.read()).toEqual(session)

  store.failWrites = true
  await expect(vault.storeFor(KEY, { ...session, token: "lost" })).rejects.toThrow()
  expect(vault.read()).toEqual(session)
  store.failWrites = false
  await vault.storeFor(KEY, { ...session, token: "access-2" })
  expect((await vault.readFor(KEY))?.token).toBe("access-2")
})

test("launch with no open connection reports the remembered server", async () => {
  const store = fakeStore({ [ACTIVE_CONNECTION]: "https://gtm.example.org" })
  expect(await startMobileSession(null, "yupcha_token", store)).toBe("https://gtm.example.org")
  expect(await startMobileSession(null, "yupcha_token", fakeStore())).toBeNull()
})

test("launch with a connection loads its session and remembers a newly chosen server", async () => {
  const store = fakeStore({ [KEY]: JSON.stringify(session), [ACTIVE_CONNECTION]: "https://stale.example.org" })
  expect(await startMobileSession("https://gtm.example.org", KEY, store)).toBeNull()
  expect(mobileSession()!.read()).toEqual(session)
  await mobileSession()!.rememberConnection("https://gtm.example.org")
  expect(store.values.get(ACTIVE_CONNECTION)).toBe("https://gtm.example.org")
})

test("without a device credential store there is no mobile session", async () => {
  // A browser tab and the desktop shell: lib/auth falls back to its other paths.
  expect(await startMobileSession("https://gtm.example.org", KEY)).toBeNull()
  expect(mobileSession()).toBeUndefined()
})
