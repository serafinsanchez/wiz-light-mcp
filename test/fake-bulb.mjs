import { createHmac } from "node:crypto";
import dgram from "node:dgram";

export const KEY = "00112233445566778899aabbccddeeff";

/** A WiZ bulb on 127.0.0.1:38899. `signed` mimics firmware that rejects unsigned writes. */
export async function startFakeBulb({ signed = false, dropFirst = 0, model = {} } = {}) {
  const bulb = { pilot: { state: false, sceneId: 0, rssi: -50 }, writes: [], signed, dropFirst };
  const socket = dgram.createSocket("udp4");
  socket.on("message", (data, rinfo) => {
    if (bulb.dropFirst > 0) return void bulb.dropFirst--;
    const { method, params, hmac } = JSON.parse(data);
    const reply = (body) =>
      socket.send(JSON.stringify({ method, env: "pro", ...body }), rinfo.port, rinfo.address);
    if (method === "registration") return reply({ result: { mac: "a8bb50123456", success: true } });
    if (method === "getPilot") return reply({ result: { mac: "a8bb50123456", ...bulb.pilot } });
    if (method === "getModelConfig") return reply({ result: model });
    if (bulb.signed) {
      if (!params.sigTs) return reply({ error: { code: -32602, message: "Invalid params" } });
      const want = createHmac("sha256", Buffer.from(KEY, "hex")).update(JSON.stringify(params)).digest("base64");
      if (hmac !== want) return reply({ error: { code: -32605, message: "Security error" } });
    }
    if (params.dimming < (model.minDimLevel ?? 10)) {
      return reply({ error: { code: -32602, message: "Invalid params" } });
    }
    const { sigTs, ...write } = params;
    bulb.writes.push(write);
    Object.assign(bulb.pilot, write);
    reply({ result: { success: true } });
  });
  await new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(38899, "127.0.0.1", resolve);
  });
  bulb.close = () => new Promise((resolve) => socket.close(resolve));
  return bulb;
}
