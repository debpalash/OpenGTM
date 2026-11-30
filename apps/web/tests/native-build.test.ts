import { expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import { join } from "node:path"

// src/lib decides whether it is the native build, and which server it is connected
// to, when it is first imported. `bun test` shares one module registry between
// files and the other tests load src/lib as the web build, so the suites for the
// native build (tests/native-build/*.suite.ts) run in a process of their own.

const dir = join(import.meta.dir, "native-build")
const suites = readdirSync(dir).filter(name => name.endsWith(".suite.ts"))

test("there are native-build suites to run", () => {
  expect(suites.length).toBeGreaterThan(0)
})

test.each(suites)("native build: %s", suite => {
  const run = Bun.spawnSync([process.execPath, "test", `./tests/native-build/${suite}`], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, VITE_OPENGTM_NATIVE: "true" },
    stdout: "pipe", stderr: "pipe"
  })
  const output = run.stdout.toString() + run.stderr.toString()
  if (run.exitCode !== 0) console.error(output)
  expect(run.exitCode).toBe(0)
  expect(output).toMatch(/\b0 fail\b/)
}, 60_000)
