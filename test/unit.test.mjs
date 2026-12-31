import assert from "node:assert/strict";
import { test } from "node:test";
import { listScenes, resolveSceneId } from "../dist/scenes.js";
import { broadcastAddresses, parseLights, signRequest } from "../dist/wiz-client.js";

test("signs requests the way pywizlight does", () => {
  // Known answer from pywizlight's test_signing.py.
  const key = Buffer.from("00112233445566778899aabbccddeeff", "hex");
  assert.deepEqual(signRequest("setPilot", { state: true }, key, 1790441723), {
    method: "setPilot",
    env: "pro",
    params: { state: true, sigTs: 1790441723 },
    hmac: "vARMv4JpVsxYabcBovABd25ISBzYT8+71v0CUtpU1sg=",
  });
});

test("resolves scenes by name or ID", () => {
  assert.equal(resolveSceneId("Ocean"), 1);
  assert.equal(resolveSceneId("wake-up"), 9);
  assert.equal(resolveSceneId("33"), 33);
  assert.equal(resolveSceneId("37"), undefined);
  assert.equal(resolveSceneId("constructor"), undefined);
  for (const { id, name } of listScenes()) assert.equal(resolveSceneId(name), id);
});

test("parses WIZ_LIGHTS and skips bad entries", () => {
  assert.deepEqual(
    [...parseLights("bedroom=192.168.1.20, My Office=A8:BB:50:12:34:56, junk, x=nope")],
    [["192.168.1.20", "bedroom"], ["a8bb50123456", "My Office"]],
  );
  assert.equal(parseLights(undefined).size, 0);
});

test("derives each interface's broadcast address", () => {
  const iface = (address, netmask, internal = false) => ({ address, netmask, internal, family: "IPv4" });
  assert.deepEqual(
    broadcastAddresses({
      lo: [iface("127.0.0.1", "255.0.0.0", true)],
      en0: [iface("192.168.1.7", "255.255.255.0")],
      vpn: [iface("10.1.2.3", "255.255.240.0")],
    }),
    ["255.255.255.255", "192.168.1.255", "10.1.15.255"],
  );
});
