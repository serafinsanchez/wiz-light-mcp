import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { KEY, startFakeBulb } from "./fake-bulb.mjs";

const SERVER = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const cleanups = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(bulbOptions, env = {}, clientOptions) {
  const bulb = await startFakeBulb(bulbOptions);
  cleanups.push(() => bulb.close());
  const client = new Client({ name: "test", version: "0" }, clientOptions);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      env: { ...process.env, WIZ_LIGHTS: "desk=127.0.0.1", ...env },
    }),
  );
  cleanups.push(() => client.close());
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return { ...result, text: result.content[0].text };
  };
  return { bulb, client, call };
}

test("lists tools with titles, annotations and object schemas", async () => {
  const { client } = await setup();
  assert.equal(client.getNegotiatedProtocolVersion(), "2025-11-25");
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    ["discover_lights", "get_status", "list_lights", "list_scenes", "set_color", "set_scene",
      "set_temperature", "toggle", "turn_off", "turn_on"],
  );
  for (const tool of tools) {
    assert.ok(tool.title && tool.annotations, tool.name);
    assert.equal(tool.inputSchema.type, "object");
  }
});

test("serves clients on the 2026-07-28 protocol", async () => {
  const { client, call } = await setup({}, {}, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  assert.equal(client.getNegotiatedProtocolVersion(), "2026-07-28");
  assert.ok(!(await call("turn_on", { target: "desk" })).isError);
});

test("controls a light by its configured name", async () => {
  const { bulb, call } = await setup();
  assert.match((await call("turn_on", { target: "Desk", brightness: 50 })).text, /Turned on at 50%/);
  await call("set_color", { target: "all", r: 0, g: 0, b: 255 });
  await call("set_scene", { target: "127.0.0.1", scene: "ocean", speed: 150 });
  await call("toggle", { target: "desk" });
  assert.deepEqual(bulb.writes, [
    { state: true, dimming: 50 },
    { state: true, r: 0, g: 0, b: 255 },
    { state: true, sceneId: 1, speed: 150 },
    { state: false },
  ]);
});

test("returns structured discovery and status", async () => {
  const { call } = await setup();
  const found = await call("discover_lights");
  assert.deepEqual(found.structuredContent.lights, [{ name: "desk", ip: "127.0.0.1", mac: "a8bb50123456" }]);
  const { structuredContent } = await call("get_status", { target: "all" });
  assert.deepEqual(structuredContent, {
    lights: [{ name: "desk", ip: "127.0.0.1", mac: "a8bb50123456", on: false, rssi: -50 }],
    errors: [],
  });
});

test("raises brightness to the bulb's minimum", async () => {
  const { bulb, call } = await setup();
  assert.match((await call("turn_on", { target: "desk", brightness: 3 })).text, /at 10%/);
  assert.equal(bulb.writes[0].dimming, 10);
});

test("keeps low brightness on bulbs that support it", async () => {
  const { bulb, call } = await setup({ model: { minDimLevel: 1 } });
  await call("turn_on", { target: "desk", brightness: 3 });
  assert.equal(bulb.writes[0].dimming, 3);
});

test("signs writes when the firmware requires it", async () => {
  const { bulb, call } = await setup({ signed: true }, { WIZ_SIGNING_KEY: KEY });
  assert.ok(!(await call("turn_on", { target: "desk" })).isError);
  assert.ok(!(await call("turn_off", { target: "desk" })).isError);
  assert.deepEqual(bulb.writes, [{ state: true }, { state: false }]);
});

test("explains a missing or wrong signing key", async () => {
  const first = await setup({ signed: true });
  const missing = await first.call("turn_on", { target: "desk" });
  assert.ok(missing.isError);
  assert.match(missing.text, /WIZ_SIGNING_KEY/);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();

  const second = await setup({ signed: true }, { WIZ_SIGNING_KEY: "ff".repeat(16) });
  assert.match((await second.call("turn_on", { target: "desk" })).text, /rejected the signature/);
});

test("retries when a packet is lost", async () => {
  const { bulb, call } = await setup();
  await call("discover_lights");
  bulb.dropFirst = 1;
  assert.ok(!(await call("turn_on", { target: "127.0.0.1" })).isError);
});

test("reports bad input as tool errors the model can fix", async () => {
  const { call } = await setup();
  for (const [tool, args] of [
    ["turn_on", { target: "desk", brightness: 500 }],
    ["set_scene", { target: "desk", scene: "nope" }],
    ["turn_on", { target: "garage" }],
  ]) {
    assert.ok((await call(tool, args)).isError, JSON.stringify(args));
  }
});
