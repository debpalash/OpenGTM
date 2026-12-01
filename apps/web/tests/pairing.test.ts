import { expect, test } from "bun:test"
import encodeQR from "qr"
import { decodeQR } from "qr/decode.js"
import { qrPath } from "../src/components/qr-code"
import { addressReach, formatPairingCode, normalizePairingCode, pairingLink, parsePairingLink } from "../src/lib/pairing"

// The pairing code and the QR code a signed-in session shows to a phone.

const CODE = "ABCD0123JKMN"

test("a typed code is read the way the server reads it", () => {
  expect(normalizePairingCode("abcd-0123 jkmn")).toBe(CODE)
  expect(normalizePairingCode("ABCD-O1l3-JKMN")).toBe("ABCD0113JKMN")
  for (const bad of ["", "ABCD-0123-JKM", "ABCD-0123-JKMNP", "ABCD-0123-JKMU", "ABCD-0123-JKM!"]) {
    expect(normalizePairingCode(bad)).toBeNull()
  }
  expect(formatPairingCode(CODE)).toBe("ABCD-0123-JKMN")
})

test("a pairing link round-trips and anything else is refused", () => {
  const link = pairingLink("https://gtm.example.org", CODE)
  expect(link).toBe("opengtm://pair?server=https%3A%2F%2Fgtm.example.org&code=ABCD0123JKMN")
  expect(parsePairingLink(` ${link}\n`)).toEqual({ server: "https://gtm.example.org", code: CODE })
  for (const bad of [
    "https://gtm.example.org", "opengtm://pair", CODE,
    pairingLink("http://192.168.1.20:3000", CODE), // plain HTTP beyond this device
    pairingLink("https://gtm.example.org/path", CODE),
    pairingLink("https://user:pw@gtm.example.org", CODE),
    pairingLink("https://gtm.example.org", "short")
  ]) expect(parsePairingLink(bad)).toBeNull()
})

test("an address is described by where a phone must be to reach it", () => {
  const kind = (origin: string) => [addressReach(origin).kind, addressReach(origin).pairable]
  expect(kind("https://gtm.example.org")).toEqual(["internet", true])
  for (const origin of ["https://192.168.1.20", "https://10.0.0.5:8443", "https://172.20.1.1", "https://100.101.102.103",
    "https://gtm.local", "https://nas", "https://box.tailnet.ts.net", "https://[fd00::1]"]) {
    expect(kind(origin)).toEqual(["private", true])
  }
  expect(kind("https://172.32.0.1")).toEqual(["internet", true])
  expect(kind("http://127.0.0.1:43123")).toEqual(["this-computer", false])
  expect(kind("https://localhost")).toEqual(["this-computer", false])
  expect(kind("http://192.168.1.20:3000")).toEqual(["not-https", false])
})

test("the drawn QR code decodes back to the pairing link", () => {
  const link = pairingLink("https://gtm.example.org", CODE)
  const { path, size } = qrPath(link)
  // Rasterise the SVG path the component draws, 4 pixels per module, and read it as a camera would.
  const scale = 4
  const side = size * scale
  const data = new Uint8Array(side * side * 4).fill(255)
  for (const [, x, y, run] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let px = Number(x) * scale; px < (Number(x) + Number(run)) * scale; px++) {
      for (let py = Number(y) * scale; py < (Number(y) + 1) * scale; py++) data.fill(0, (py * side + px) * 4, (py * side + px) * 4 + 3)
    }
  }
  expect(decodeQR({ width: side, height: side, data })).toBe(link)
  expect(encodeQR(link, "raw", { ecc: "medium", border: 4 }).length).toBe(size)
})
