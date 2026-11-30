import { expect, test } from "bun:test"
import { Connectivity, RETRY_DELAYS_MS } from "../src/lib/offline/connectivity"

function harness(start: { device: boolean; server: boolean }) {
  const world = { ...start, probes: 0, time: 1000 }
  const timers: { run: () => void; delay: number }[] = []
  const connectivity = new Connectivity({
    deviceOnline: () => world.device,
    probe: async () => { world.probes++; return world.server },
    now: () => world.time,
    schedule: (run, delay) => {
      const timer = { run, delay }
      timers.push(timer)
      return () => { timers.splice(timers.indexOf(timer), 1) }
    },
  })
  const seen: string[] = []
  connectivity.subscribe(() => seen.push(connectivity.getSnapshot().reason))
  return { world, timers, connectivity, seen }
}

test("a device with a network is not reported offline until the server fails to answer", async () => {
  const { world, connectivity, seen, timers } = harness({ device: true, server: true })
  expect(connectivity.getSnapshot()).toMatchObject({ online: true, reason: "online" })

  // One failed request is a suspicion, not a verdict: the server still answers.
  connectivity.suspectFailure()
  await connectivity.check()
  expect(seen).toEqual([])

  // Off the office network: the browser says online, the server is gone.
  world.server = false
  connectivity.suspectFailure()
  await connectivity.check()
  expect(connectivity.getSnapshot()).toMatchObject({ online: false, reason: "server-unreachable" })
  expect(timers.map((timer) => timer.delay)).toEqual([RETRY_DELAYS_MS[0]])
})

test("an unreachable server is retried with a growing delay and recovers without the user", async () => {
  const { world, connectivity, timers, seen } = harness({ device: true, server: false })
  await connectivity.check()
  for (const expected of RETRY_DELAYS_MS.slice(1)) {
    timers.shift()!.run()
    await connectivity.check()
    expect(timers[0].delay).toBe(expected)
  }
  world.server = true
  timers.shift()!.run()
  await connectivity.check()
  expect(connectivity.getSnapshot().online).toBe(true)
  expect(timers).toEqual([])
  expect(seen).toEqual(["server-unreachable", "online"])
})

test("losing the network is immediate; regaining it is confirmed with the server first", async () => {
  const { world, connectivity, timers } = harness({ device: true, server: true })
  world.device = false
  await connectivity.deviceChanged()
  expect(connectivity.getSnapshot()).toMatchObject({ online: false, reason: "device-offline" })
  const probesWhileOffline = world.probes
  await connectivity.check()
  expect(world.probes).toBe(probesWhileOffline)

  // Wi-Fi is back but it is a network the server is not on.
  world.device = true
  world.server = false
  await connectivity.deviceChanged()
  expect(connectivity.getSnapshot().reason).toBe("server-unreachable")

  // Losing the network again cancels the pending server retry.
  world.device = false
  await connectivity.deviceChanged()
  expect(timers).toEqual([])
})

test("concurrent checks share one request to the server", async () => {
  const { world, connectivity } = harness({ device: true, server: true })
  await Promise.all([connectivity.check(), connectivity.check(), connectivity.check()])
  expect(world.probes).toBe(1)
})
