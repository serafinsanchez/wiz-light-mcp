#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { registerTools } from "./tools.js";
import { discover } from "./wiz-client.js";

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

// Best-effort warm-up. Tools wait for it, and scan again if it found nothing.
discover().catch((err: Error) => {
  console.error(`wiz-light: startup discovery failed: ${err.message}`);
});

// serveStdio handles both the 2025 `initialize` handshake and the stateless
// 2026-07-28 protocol. A server wired to StdioServerTransport only speaks 2025.
const handle = serveStdio(() => {
  const server = new McpServer(
    { name: "wiz-light", title: "WiZ Lights", version },
    {
      instructions:
        'Controls WiZ smart lights on the local network. Every tool that takes a target accepts a light name, an IP address, or "all". Lights are discovered automatically, so call discover_lights only when one is missing.',
    },
  );
  registerTools(server);
  return server;
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void handle.close().finally(() => process.exit(0));
  });
}
