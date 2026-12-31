import { createHmac } from "node:crypto";
import dgram from "node:dgram";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";

const WIZ_PORT = 38899;
const TIMEOUT_MS = 3000;
const DISCOVERY_MS = 3000;
// UDP drops packets, so each request is repeated until something answers.
const RESEND_AT_MS = [0, 750, 1500];

const INVALID_PARAMS = -32602;
const SECURITY_ERROR = -32605;

export interface WizResponse {
  method: string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export interface BulbInfo {
  name: string;
  ip: string;
  mac?: string;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const normalizeMac = (mac: string) => mac.toLowerCase().replace(/[^0-9a-f]/g, "");

/**
 * Parses WIZ_LIGHTS, e.g. "bedroom=192.168.1.20,office=a8:bb:50:12:34:56".
 * Bulbs don't report the name given to them in the WiZ app, so names have to
 * come from here.
 */
export function parseLights(value: string | undefined): Map<string, string> {
  const names = new Map<string, string>(); // IP or normalized MAC -> name
  for (const entry of (value ?? "").split(",")) {
    if (!entry.trim()) continue;
    const eq = entry.indexOf("=");
    const name = entry.slice(0, eq).trim();
    const address = entry.slice(eq + 1).trim();
    const key = isIPv4(address) ? address : normalizeMac(address);
    if (eq < 1 || !name || !(isIPv4(key) || key.length === 12)) {
      console.error(`wiz-light: ignoring WIZ_LIGHTS entry "${entry.trim()}" (expected name=IP or name=MAC)`);
      continue;
    }
    names.set(key, name);
  }
  return names;
}

function parseSigningKey(value: string | undefined): Buffer | undefined {
  if (!value) return undefined;
  if (!/^[0-9a-f]{32}$/i.test(value)) {
    console.error("wiz-light: ignoring WIZ_SIGNING_KEY (expected 32 hex characters)");
    return undefined;
  }
  return Buffer.from(value, "hex");
}

const configuredNames = parseLights(process.env.WIZ_LIGHTS);
const signingKey = parseSigningKey(process.env.WIZ_SIGNING_KEY);

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** The bulb checks an HMAC of the exact `params` JSON, so key order matters. */
export function signRequest(
  method: string,
  params: Record<string, unknown>,
  key: Buffer,
  timestamp = Math.floor(Date.now() / 1000),
) {
  const signed = { ...params, sigTs: timestamp };
  const hmac = createHmac("sha256", key).update(JSON.stringify(signed)).digest("base64");
  return { method, env: "pro", params: signed, hmac };
}

function exchange(ip: string, request: { method: string }): Promise<WizResponse> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    const payload = JSON.stringify(request);

    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      resends.forEach(clearTimeout);
      clearTimeout(timeout);
      socket.close();
      settle();
    };
    const resends = RESEND_AT_MS.map((ms) =>
      setTimeout(() => socket.send(payload, WIZ_PORT, ip), ms),
    );
    const timeout = setTimeout(
      () => finish(() => reject(new Error(`No response from ${ip} after ${TIMEOUT_MS}ms`))),
      TIMEOUT_MS,
    );

    socket.on("error", (err) => finish(() => reject(err)));
    socket.on("message", (data, rinfo) => {
      if (rinfo.address !== ip) return;
      let response: WizResponse;
      try {
        response = JSON.parse(data.toString());
      } catch {
        return; // Not a WiZ reply; keep waiting.
      }
      if (response?.method !== request.method) return;
      finish(() => resolve(response));
    });
  });
}

// Bulbs that have rejected an unsigned write. Homes can mix firmware versions.
const needsSignature = new Set<string>();

/** Sends a command and returns its result. Throws if the bulb reports an error. */
export async function sendCommand(
  ip: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  let response: WizResponse | undefined;
  if (!(signingKey && needsSignature.has(ip))) {
    response = await exchange(ip, { method, params } as { method: string });
  }
  // Newer firmware answers reads, but rejects unsigned writes this way.
  if (signingKey && (!response || response.error?.code === INVALID_PARAMS)) {
    response = await exchange(ip, signRequest(method, params, signingKey));
    if (!response.error) needsSignature.add(ip);
  }

  const error = response?.error;
  if (error?.code === SECURITY_ERROR) {
    throw new Error(
      `${error.message}: the bulb rejected the signature. Check WIZ_SIGNING_KEY and this computer's clock.`,
    );
  }
  if (error?.code === INVALID_PARAMS) {
    throw new Error(
      `${error.message}: the bulb doesn't support this setting${
        signingKey ? "." : ", or its firmware only accepts signed commands (set WIZ_SIGNING_KEY, see the README)."
      }`,
    );
  }
  if (error) throw new Error(error.message);
  return response?.result ?? {};
}

/** Raises a brightness below the bulb's minimum, which it would reject. */
export async function clampBrightness(ip: string, brightness: number): Promise<number> {
  const DEFAULT_MIN = 10;
  if (brightness >= DEFAULT_MIN) return brightness;
  const model = await sendCommand(ip, "getModelConfig").catch(() => undefined);
  const min = model?.minDimLevel;
  return Math.max(brightness, typeof min === "number" ? min : DEFAULT_MIN);
}

// ---------------------------------------------------------------------------
// Discovery and registry
// ---------------------------------------------------------------------------

const registry = new Map<string, BulbInfo>(); // MAC -> bulb

/** 255.255.255.255 only leaves by one interface, which a VPN often takes over. */
export function broadcastAddresses(interfaces = networkInterfaces()): string[] {
  const addresses = new Set(["255.255.255.255"]);
  for (const iface of Object.values(interfaces).flatMap((list) => list ?? [])) {
    if (iface.family !== "IPv4" || iface.internal) continue;
    const mask = iface.netmask.split(".").map(Number);
    addresses.add(
      iface.address
        .split(".")
        .map((octet, i) => Number(octet) | (~(mask[i] ?? 255) & 255))
        .join("."),
    );
  }
  return [...addresses];
}

let inFlight: Promise<BulbInfo[]> | undefined;

/** Scans the network. Concurrent callers share one scan. */
export function discover(): Promise<BulbInfo[]> {
  inFlight ??= scan().finally(() => {
    inFlight = undefined;
  });
  return inFlight;
}

function scan(): Promise<BulbInfo[]> {
  return new Promise((resolve, reject) => {
    const found = new Map<string, BulbInfo>();
    const socket = dgram.createSocket("udp4");
    // register:false asks for a reply without subscribing to updates.
    const payload = JSON.stringify({
      method: "registration",
      params: { phoneMac: "AAAAAAAAAAAA", register: false, phoneIp: "1.2.3.4", id: "1" },
    });
    const targets = [...broadcastAddresses(), ...[...configuredNames.keys()].filter((k) => isIPv4(k))];
    let sent = false;
    let sendError: Error | undefined;
    const timers: NodeJS.Timeout[] = [];

    socket.on("message", (data, rinfo) => {
      try {
        const mac = JSON.parse(data.toString())?.result?.mac;
        if (typeof mac !== "string") return;
        const name =
          configuredNames.get(normalizeMac(mac)) ??
          configuredNames.get(rinfo.address) ??
          `WiZ-${mac.slice(-6)}`;
        found.set(mac, { name, ip: rinfo.address, mac });
      } catch {
        // Not a WiZ reply.
      }
    });
    socket.on("error", (err) => {
      timers.forEach(clearTimeout);
      socket.close();
      reject(err);
    });

    // Don't keep the server alive for a scan once its client has gone.
    socket.unref();
    socket.bind(() => {
      socket.setBroadcast(true);
      for (const ms of RESEND_AT_MS) {
        timers.push(
          setTimeout(() => {
            for (const target of targets) {
              socket.send(payload, WIZ_PORT, target, (err) => {
                if (err) sendError = err;
                else sent = true;
              });
            }
          }, ms),
        );
      }
      timers.push(
        setTimeout(() => {
          socket.close();
          if (!sent && sendError) return reject(sendError);
          for (const [mac, bulb] of found) registry.set(mac, bulb);
          resolve([...found.values()]);
        }, DISCOVERY_MS),
      );
      for (const timer of timers) timer.unref();
    });
  });
}

/** Discovered bulbs, plus any configured by IP that haven't answered yet. */
export function getRegistry(): BulbInfo[] {
  const bulbs = [...registry.values()];
  for (const [address, name] of configuredNames) {
    if (isIPv4(address) && !bulbs.some((b) => b.ip === address)) {
      bulbs.push({ name, ip: address });
    }
  }
  return bulbs;
}

function match(target: string): BulbInfo[] {
  const wanted = target.trim().toLowerCase();
  const bulbs = getRegistry();
  if (wanted === "all") return bulbs;
  const exact = bulbs.filter((b) => b.name.toLowerCase() === wanted);
  return exact.length > 0 || !wanted
    ? exact
    : bulbs.filter((b) => b.name.toLowerCase().includes(wanted));
}

export async function resolveTarget(target: string): Promise<BulbInfo[]> {
  const ip = target.trim();
  if (isIPv4(ip)) {
    return [getRegistry().find((b) => b.ip === ip) ?? { name: ip, ip }];
  }

  // A running scan could still add to "all" or to a partial match, so only an
  // exact name can skip the wait.
  const wanted = ip.toLowerCase();
  const known = getRegistry().filter((b) => b.name.toLowerCase() === wanted);
  if (known.length > 0 && wanted !== "all") return known;

  if (inFlight) await inFlight.catch(() => {});
  let bulbs = match(target);
  if (bulbs.length === 0) {
    await discover();
    bulbs = match(target);
  }
  if (bulbs.length > 0) return bulbs;

  const names = getRegistry().map((b) => `  - "${b.name}" (${b.ip})`).join("\n");
  throw new Error(
    names
      ? `Unknown light "${target}". Known lights:\n${names}`
      : 'No WiZ lights found. Check that they are powered on, on this network, and have "Allow Local Communication" enabled in the WiZ app, or pass an IP address.',
  );
}
