import { expect, test } from "bun:test"
import { createPushController, parseStoredPush, PUSH_EVENTS, type PushDeps, type PushPermission, type StoredPush } from "../src/lib/push"

// Phone notifications are opt-in: the permission prompt appears only when the
// user turns them on, the token is registered per server and account, and it is
// removed at sign-out.

function setup(options: {
  stored?: StoredPush | null; permission?: PushPermission; answer?: PushPermission
  server?: string[]; device?: boolean; token?: string
} = {}) {
  const calls: string[] = []
  const world = {
    stored: options.stored ?? null as StoredPush | null,
    permission: options.permission ?? "prompt" as PushPermission,
    answer: options.answer ?? "granted" as PushPermission,
    server: options.server ?? ["android", "ios"],
    token: options.token ?? "token-1",
    registered: [] as unknown[],
    failRegister: false, failUnregister: false, serverDown: false
  }
  const deps: PushDeps = {
    platform: "android",
    origin: "https://gtm.example.org",
    async serverPlatforms() { if (world.serverDown) throw new TypeError("offline"); return world.server },
    deviceSupported: async () => options.device ?? true,
    async checkPermission() { calls.push("check"); return world.permission },
    async requestPermission() { calls.push("prompt"); world.permission = world.answer; return world.permission },
    async deviceToken() { calls.push("token"); return world.token },
    async dropDeviceToken() { calls.push("drop") },
    async register(registration) {
      calls.push("register")
      if (world.failRegister) throw new Error("The server answered 503.")
      world.registered.push(registration)
    },
    async unregister(token) {
      calls.push(`unregister ${token}`)
      if (world.failUnregister) throw new TypeError("offline")
    },
    load: () => world.stored,
    save: value => { world.stored = { ...value } }
  }
  return { calls, world, push: createPushController(deps) }
}
const OPTED_IN: StoredPush = { enabled: true, events: [...PUSH_EVENTS], showDetails: false, token: "token-1" }

test("nothing is asked of the phone until the user opts in", async () => {
  const { calls, push, world } = setup()
  await push.sync()
  expect(push.state().status).toBe("off")
  expect(calls).toEqual([])
  expect(world.registered).toEqual([])
})

test("opting in asks for permission, then registers this device for the server and account", async () => {
  const { calls, push, world } = setup()
  await push.sync()
  await push.enable()
  expect(calls).toEqual(["prompt", "token", "register"])
  expect(world.registered).toEqual([{
    platform: "android", token: "token-1", origin: "https://gtm.example.org",
    events: ["run.completed", "run.failed", "draft.review"], show_details: false
  }])
  expect(push.state()).toEqual({ status: "on", events: [...PUSH_EVENTS], showDetails: false })
  expect(world.stored).toEqual(OPTED_IN)
})

test("a refused permission leaves notifications off and registers nothing", async () => {
  const { calls, push, world } = setup({ answer: "denied" })
  await push.enable()
  expect(push.state().status).toBe("denied")
  expect(calls).toEqual(["prompt"])
  expect(world.stored?.enabled).toBe(false)
})

test("a server without credentials, an older server, or a build without push shows nothing", async () => {
  for (const options of [{ server: [] }, { server: ["ios"] }, { device: false }]) {
    const { calls, push } = setup({ ...options, stored: OPTED_IN, permission: "granted" })
    await push.sync()
    await push.enable()
    await push.disable()
    expect(push.state().status).toBe("unavailable")
    expect(calls).toEqual([])
  }
  const { push, world } = setup()
  world.serverDown = true
  await push.sync()
  expect(push.state().status).toBe("unavailable")
})

test("an earlier opt-in is renewed at launch without prompting", async () => {
  const { calls, push, world } = setup({ stored: OPTED_IN, permission: "granted", token: "token-2" })
  await push.sync()
  // The device replaced its token: the new one is registered and the old one removed.
  expect(calls).toEqual(["check", "token", "register", "unregister token-1"])
  expect(world.stored?.token).toBe("token-2")
  expect(push.state().status).toBe("on")
})

test("permission taken away in the phone's settings is reported, not asked for again", async () => {
  const { calls, push } = setup({ stored: OPTED_IN, permission: "denied" })
  await push.sync()
  expect(push.state().status).toBe("denied")
  expect(calls).toEqual(["check"])
})

test("turning notifications off removes the registration and the device token", async () => {
  const { calls, push, world } = setup({ stored: OPTED_IN, permission: "granted" })
  await push.sync()
  calls.length = 0
  await push.disable()
  expect(calls).toEqual(["unregister token-1", "drop"])
  expect(world.stored).toEqual({ enabled: false, events: [...PUSH_EVENTS], showDetails: false })
  expect(push.state().status).toBe("off")
})

test("signing out unregisters this device; signing in again resumes without a prompt", async () => {
  const { calls, push, world } = setup({ stored: OPTED_IN, permission: "granted" })
  await push.sync()
  calls.length = 0
  await push.signOut()
  expect(calls).toEqual(["unregister token-1", "drop"])
  expect(world.stored).toEqual({ enabled: true, events: [...PUSH_EVENTS], showDetails: false })

  // A second sign-out has nothing left to remove.
  await push.signOut()
  expect(calls).toEqual(["unregister token-1", "drop"])

  calls.length = 0
  await push.sync()
  expect(calls).toEqual(["check", "token", "register"])
})

test("offline at sign-out, the device token is still invalidated", async () => {
  const { calls, push, world } = setup({ stored: OPTED_IN, permission: "granted" })
  await push.sync()
  world.failUnregister = true
  calls.length = 0
  await push.signOut()
  expect(calls).toEqual(["unregister token-1", "drop"])
  expect(world.stored?.token).toBeUndefined()
})

test("a session the server already ended only invalidates the device token", async () => {
  const { calls, push } = setup({ stored: OPTED_IN, permission: "granted" })
  await push.sync()
  calls.length = 0
  await push.signOut(false)
  expect(calls).toEqual(["drop"])
})

test("record details stay off the lock screen unless the user turns them on", async () => {
  const { push, world } = setup()
  await push.enable()
  expect(world.registered.at(-1)).toMatchObject({ show_details: false })
  await push.update({ showDetails: true })
  expect(world.registered.at(-1)).toMatchObject({ show_details: true })
  await push.update({ events: ["draft.review", "not-an-event" as never] })
  expect(world.registered.at(-1)).toMatchObject({ events: ["draft.review"], show_details: true })
  expect(push.state()).toEqual({ status: "on", events: ["draft.review"], showDetails: true })
})

test("a choice the server did not accept is not kept", async () => {
  const { push, world } = setup()
  await push.enable()
  world.failRegister = true
  await push.update({ showDetails: true })
  expect(push.state()).toMatchObject({ status: "failed", showDetails: false, error: "The server answered 503." })
  expect(world.stored?.showDetails).toBe(false)
})

test("choices made while notifications are off are kept for later and sent nowhere", async () => {
  const { calls, push, world } = setup()
  await push.sync()
  await push.update({ events: ["run.failed"] })
  expect(calls).toEqual([])
  expect(world.stored).toEqual({ enabled: false, events: ["run.failed"], showDetails: false })
  await push.enable()
  expect(world.registered.at(-1)).toMatchObject({ events: ["run.failed"] })
})

test("a failed registration is shown and the opt-in is not recorded", async () => {
  const { push, world } = setup()
  world.failRegister = true
  await push.enable()
  expect(push.state()).toMatchObject({ status: "failed", error: "The server answered 503." })
  expect(world.stored?.enabled ?? false).toBe(false)
})

test("what is stored on the device is validated when read", () => {
  expect(parseStoredPush(null)).toBeNull()
  expect(parseStoredPush("{")).toBeNull()
  expect(parseStoredPush('{"enabled":"yes","events":["run.failed","x"],"showDetails":1,"token":5}'))
    .toEqual({ enabled: false, events: ["run.failed"], showDetails: false })
  expect(parseStoredPush(JSON.stringify(OPTED_IN))).toEqual(OPTED_IN)
})
