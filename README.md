# wiz-light-mcp

MCP server for controlling [WiZ](https://www.wizconnected.com/) smart lights from [Claude Code](https://code.claude.com/docs/en/overview) and other MCP clients.

> "Turn my light blue" / "Set focus mode" / "Discover all my lights", right from a Claude conversation.

## Features

- **Discover** WiZ bulbs on your local network automatically
- **Power** control: on, off, toggle
- **Color**: set any RGB color
- **Temperature**: warm white (2200K) to cool daylight (6500K)
- **Scenes**: 38 built-in scenes (Ocean, Focus, Party, Sunset, and more)
- **Multi-bulb**: control bulbs by name or all at once
- **Newer firmware**: signs commands for bulbs that require it

## Quick Start

The package isn't on npm yet, so build it from source:

```bash
git clone https://github.com/serafinsanchez/wiz-light-mcp.git
cd wiz-light-mcp
npm install
npm run build
```

### Claude Code

From the `wiz-light-mcp` folder:

```bash
claude mcp add --scope user wiz-light -- node "$PWD/dist/index.js"
```

`--scope user` makes it available in all your projects. Check it with `claude mcp list`, then in any conversation:

```
You: discover my lights
You: turn on all the lights at 50% brightness
You: set all the lights to sunset
You: what color is the light at 192.168.1.20?
```

### Naming your lights

WiZ bulbs don't share the names you gave them in the WiZ app, so they show up as `WiZ-` plus the end of their MAC address. Set `WIZ_LIGHTS` to use your own names, by IP or MAC address (`discover_lights` prints both):

```bash
claude mcp remove --scope user wiz-light
claude mcp add --scope user wiz-light -e WIZ_LIGHTS="bedroom=a8:bb:50:12:34:56,office=192.168.1.20" -- node "$PWD/dist/index.js"
```

A MAC address keeps working when the bulb's IP changes. An IP address also works on networks that block broadcast discovery.

### Other MCP Clients

Any MCP client that supports stdio can use this server:

```json
{
  "mcpServers": {
    "wiz-light": {
      "command": "node",
      "args": ["/absolute/path/to/wiz-light-mcp/dist/index.js"],
      "env": { "WIZ_LIGHTS": "bedroom=192.168.1.20" }
    }
  }
}
```

It speaks both the 2026-07-28 MCP protocol and the earlier `initialize`-based versions.

## Configuration

| Variable | Description |
|---|---|
| `WIZ_LIGHTS` | Comma-separated `name=IP` or `name=MAC` pairs |
| `WIZ_SIGNING_KEY` | 32-character key for firmware that only accepts signed commands (see [Troubleshooting](#troubleshooting)) |

## Tools

| Tool | Description |
|------|-------------|
| `discover_lights` | Scan the network for WiZ bulbs |
| `list_lights` | List known bulbs without scanning again |
| `turn_on` | Turn on lights (optional brightness) |
| `turn_off` | Turn off lights |
| `toggle` | Toggle power |
| `set_color` | Set RGB color |
| `set_temperature` | Set white color temperature (2200-6500K) |
| `set_scene` | Activate a built-in scene by name or ID (optional speed) |
| `get_status` | Get the current state of one or more lights |
| `list_scenes` | List all 38 available scenes |

## Scenes

Ocean, Romance, Sunset, Party, Fireplace, Cozy, Forest, Pastel Colors, Wake Up, Bedtime, Warm White, Daylight, Cool White, Night Light, Focus, Relax, True Colors, TV Time, Plant Growth, Spring, Summer, Fall, Deep Dive, Jungle, Mojito, Club, Christmas, Halloween, Candlelight, Golden White, Pulse, Steampunk, Diwali, White, Alarm, Snowy Sky, Dim-to-Warm, Rhythm

Some bulbs support only a subset, depending on model and firmware.

## Requirements

- A [WiZ](https://www.wizconnected.com/) smart bulb on the same WiFi network
- Node.js 20+
- "Allow Local Communication" enabled in the WiZ app

## How It Works

WiZ bulbs run a local UDP server on port 38899 that accepts JSON commands, with no cloud involved. This MCP server sends UDP packets directly to your bulbs on the local network.

## Troubleshooting

**No bulbs found:** Make sure bulbs are powered on, on the same WiFi, and "Allow Local Communication" is enabled in the WiZ app.

**Status works but nothing changes the light ("Invalid params"):** Some newer firmware rejects unsigned commands. Export your home for local integration from the WiZ app, which gives you a JSON file, and set `WIZ_SIGNING_KEY` to its `udp_signing_key` value. Treat it like a password. "Security error" means the key is wrong or this computer's clock is off.

**The light changes back when Claude finishes:** That's [claude-code-wiz-light](https://github.com/serafinsanchez/claude-code-wiz-light), if you use it on the same bulb. Its hooks set the light on every prompt and turn it off after every response.

**Bulb IP changed:** Run `discover_lights` again. Consider setting a static IP in your router's DHCP settings.

**Timeout errors:** The bulb may be unresponsive. Try power-cycling it.

## Development

```bash
npm test
```

The tests run the server against a simulated bulb on `127.0.0.1:38899`, so no hardware is needed. To poke at it by hand, run `npx @modelcontextprotocol/inspector node dist/index.js`.

## License

MIT
