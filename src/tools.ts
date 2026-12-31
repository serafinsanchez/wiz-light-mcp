import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { listScenes, resolveSceneId, SCENES } from "./scenes.js";
import {
  clampBrightness,
  discover,
  getRegistry,
  resolveTarget,
  sendCommand,
  type BulbInfo,
} from "./wiz-client.js";

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const target = z
  .string()
  .min(1)
  .describe('Light name, IP address, or "all" for every discovered light');
const brightness = z
  .number()
  .int()
  .min(1)
  .max(100)
  .optional()
  .describe("Brightness percentage. Most bulbs can't go below 10, and lower values are raised to the bulb's minimum");
const channel = (name: string) => z.number().int().min(0).max(255).describe(`${name} channel 0-255`);

const light = z.object({ name: z.string(), ip: z.string(), mac: z.string().optional() });
const lightList = z.object({ lights: z.array(light) });
const status = light.extend({
  on: z.boolean(),
  brightness: z.number().optional(),
  temperature: z.number().optional().describe("Kelvin"),
  color: z.object({ r: z.number(), g: z.number(), b: z.number() }).optional(),
  scene: z.object({ id: z.number(), name: z.string() }).optional(),
  speed: z.number().optional(),
  rssi: z.number().optional().describe("Wi-Fi signal in dBm"),
});
type Status = z.infer<typeof status>;

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const SETTER = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const text = (value: string): CallToolResult => ({ content: [{ type: "text", text: value }] });
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Turns a thrown error into a tool error the model can read and act on. */
async function guard(run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run();
  } catch (err) {
    return { ...text(`Error: ${message(err)}`), isError: true };
  }
}

/** Runs an action on every matching light in parallel, reporting each outcome. */
function onLights(target: string, action: (bulb: BulbInfo) => Promise<string>) {
  return guard(async () => {
    const bulbs = await resolveTarget(target);
    const outcomes = await Promise.allSettled(bulbs.map(action));
    const lines = outcomes.map((outcome, i) => {
      const ok = outcome.status === "fulfilled";
      const { name, ip } = bulbs[i]!;
      return `${ok ? "\u2713" : "\u2717"} ${name} (${ip}): ${ok ? outcome.value : message(outcome.reason)}`;
    });
    return {
      ...text(lines.join("\n")),
      ...(outcomes.some((o) => o.status === "rejected") ? { isError: true } : {}),
    };
  });
}

async function setPilot(
  bulb: BulbInfo,
  params: Record<string, unknown>,
  brightness?: number,
): Promise<string> {
  const dimming =
    brightness === undefined ? undefined : await clampBrightness(bulb.ip, brightness);
  await sendCommand(bulb.ip, "setPilot", {
    ...params,
    ...(dimming === undefined ? {} : { dimming }),
  });
  return dimming === undefined ? "" : ` at ${dimming}% brightness`;
}

const formatLights = (bulbs: BulbInfo[]) =>
  bulbs.map((b) => `- ${b.name} (${b.ip}${b.mac ? `, MAC: ${b.mac}` : ""})`).join("\n");

async function readStatus(bulb: BulbInfo): Promise<Status> {
  const pilot = await sendCommand(bulb.ip, "getPilot");
  const num = (key: string) => (typeof pilot[key] === "number" ? pilot[key] : undefined);
  const [r, g, b, sceneId] = [num("r"), num("g"), num("b"), num("sceneId")];
  const hasColor = r !== undefined || g !== undefined || b !== undefined;
  return {
    ...bulb,
    on: pilot.state === true,
    brightness: num("dimming"),
    temperature: num("temp"),
    color: hasColor ? { r: r ?? 0, g: g ?? 0, b: b ?? 0 } : undefined,
    // 0 means no scene is active.
    scene: sceneId ? { id: sceneId, name: SCENES.get(sceneId) ?? "Unknown" } : undefined,
    speed: num("speed"),
    rssi: num("rssi"),
  };
}

function formatStatus(s: Status): string {
  return [
    `${s.name} (${s.ip})`,
    `Power: ${s.on ? "ON" : "OFF"}`,
    s.brightness !== undefined && `Brightness: ${s.brightness}%`,
    s.temperature !== undefined && `Temperature: ${s.temperature}K`,
    s.color && `Color: RGB(${s.color.r}, ${s.color.g}, ${s.color.b})`,
    s.scene && `Scene: ${s.scene.name} (ID ${s.scene.id})`,
    s.speed !== undefined && `Speed: ${s.speed}`,
    s.rssi !== undefined && `Signal: ${s.rssi} dBm`,
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export function registerTools(server: McpServer): void {
  server.registerTool(
    "discover_lights",
    {
      title: "Discover lights",
      description: "Scan the local network for WiZ smart lights. Takes about 3 seconds.",
      outputSchema: lightList,
      annotations: READ_ONLY,
    },
    () =>
      guard(async () => {
        const lights = await discover();
        return {
          ...text(
            lights.length > 0
              ? `Discovered ${lights.length} light(s):\n${formatLights(lights)}`
              : 'No WiZ lights found. Check that they are powered on, on this network, and have "Allow Local Communication" enabled in the WiZ app.',
          ),
          structuredContent: { lights },
        };
      }),
  );

  server.registerTool(
    "list_lights",
    {
      title: "List lights",
      description: "List the lights already discovered or configured, without scanning again",
      outputSchema: lightList,
      annotations: READ_ONLY,
    },
    async () => {
      const lights = getRegistry();
      return {
        ...text(
          lights.length > 0
            ? `Known lights (${lights.length}):\n${formatLights(lights)}`
            : "No lights known yet. Run discover_lights first.",
        ),
        structuredContent: { lights },
      };
    },
  );

  server.registerTool(
    "turn_on",
    {
      title: "Turn on",
      description: "Turn on one or more lights, optionally at a given brightness",
      inputSchema: z.object({ target, brightness }),
      annotations: SETTER,
    },
    ({ target, brightness }) =>
      onLights(target, async (bulb) => `Turned on${await setPilot(bulb, { state: true }, brightness)}`),
  );

  server.registerTool(
    "turn_off",
    {
      title: "Turn off",
      description: "Turn off one or more lights",
      inputSchema: z.object({ target }),
      annotations: SETTER,
    },
    ({ target }) =>
      onLights(target, async (bulb) => {
        await setPilot(bulb, { state: false });
        return "Turned off";
      }),
  );

  server.registerTool(
    "toggle",
    {
      title: "Toggle",
      description: "Flip the power state of one or more lights",
      inputSchema: z.object({ target }),
      annotations: { ...SETTER, idempotentHint: false },
    },
    ({ target }) =>
      onLights(target, async (bulb) => {
        const { on } = await readStatus(bulb);
        await setPilot(bulb, { state: !on });
        return `Toggled ${on ? "off" : "on"}`;
      }),
  );

  server.registerTool(
    "set_color",
    {
      title: "Set color",
      description: "Set the RGB color of one or more lights, turning them on",
      inputSchema: z.object({
        target,
        r: channel("Red"),
        g: channel("Green"),
        b: channel("Blue"),
        brightness,
      }),
      annotations: SETTER,
    },
    ({ target, r, g, b, brightness }) =>
      onLights(
        target,
        async (bulb) =>
          `Color set to RGB(${r}, ${g}, ${b})${await setPilot(bulb, { state: true, r, g, b }, brightness)}`,
      ),
  );

  server.registerTool(
    "set_temperature",
    {
      title: "Set color temperature",
      description: "Set the white color temperature of one or more lights, turning them on",
      inputSchema: z.object({
        target,
        temp: z
          .number()
          .int()
          .min(2200)
          .max(6500)
          .describe("Kelvin, from 2200 (warm white) to 6500 (cool daylight)"),
        brightness,
      }),
      annotations: SETTER,
    },
    ({ target, temp, brightness }) =>
      onLights(
        target,
        async (bulb) =>
          `Temperature set to ${temp}K${await setPilot(bulb, { state: true, temp }, brightness)}`,
      ),
  );

  server.registerTool(
    "set_scene",
    {
      title: "Set scene",
      description: "Activate a built-in WiZ scene on one or more lights, turning them on",
      inputSchema: z.object({
        target,
        scene: z.string().min(1).describe('Scene name (e.g. "Ocean") or ID (e.g. "1"), see list_scenes'),
        speed: z
          .number()
          .int()
          .min(10)
          .max(200)
          .optional()
          .describe("Speed percentage for animated scenes, 10-200"),
      }),
      annotations: SETTER,
    },
    async ({ target, scene, speed }) => {
      const sceneId = resolveSceneId(scene);
      if (sceneId === undefined) {
        const available = listScenes().map((s) => s.name).join(", ");
        return { ...text(`Unknown scene "${scene}". Available scenes: ${available}`), isError: true };
      }
      return onLights(target, async (bulb) => {
        await setPilot(bulb, { state: true, sceneId, ...(speed === undefined ? {} : { speed }) });
        return `Scene set to "${SCENES.get(sceneId)}"${speed === undefined ? "" : ` at speed ${speed}`}`;
      });
    },
  );

  server.registerTool(
    "get_status",
    {
      title: "Get status",
      description: "Get the power, brightness, color and scene of one or more lights",
      inputSchema: z.object({ target }),
      outputSchema: z.object({
        lights: z.array(status),
        errors: z.array(z.object({ name: z.string(), ip: z.string(), error: z.string() })),
      }),
      annotations: READ_ONLY,
    },
    ({ target }) =>
      guard(async () => {
        const bulbs = await resolveTarget(target);
        const lights: Status[] = [];
        const errors: Array<{ name: string; ip: string; error: string }> = [];
        for (const [i, outcome] of (await Promise.allSettled(bulbs.map(readStatus))).entries()) {
          const { name, ip } = bulbs[i]!;
          if (outcome.status === "fulfilled") lights.push(outcome.value);
          else errors.push({ name, ip, error: message(outcome.reason) });
        }
        return {
          ...text(
            [
              ...lights.map(formatStatus),
              ...errors.map((e) => `${e.name} (${e.ip})\nError: ${e.error}`),
            ].join("\n\n"),
          ),
          structuredContent: { lights, errors },
          ...(errors.length > 0 ? { isError: true } : {}),
        };
      }),
  );

  server.registerTool(
    "list_scenes",
    {
      title: "List scenes",
      description: "List the built-in WiZ scenes with their IDs. Some bulbs support only a subset.",
      outputSchema: z.object({ scenes: z.array(z.object({ id: z.number(), name: z.string() })) }),
      annotations: READ_ONLY,
    },
    async () => {
      const scenes = listScenes();
      return {
        ...text(
          `Available scenes (${scenes.length}):\n${scenes.map((s) => `${s.id}: ${s.name}`).join("\n")}`,
        ),
        structuredContent: { scenes },
      };
    },
  );
}
