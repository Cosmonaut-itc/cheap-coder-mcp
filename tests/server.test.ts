import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";

describe("cheap-coder-mcp server (handshake + ping tool)", () => {
  let client: Client;

  beforeEach(async () => {
    const server = createServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    client = new Client({ name: "test-client", version: "0.0.0" });

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
  });

  afterEach(async () => {
    await client.close();
  });

  it("completa el handshake MCP y lista cheap_coder_ping, cheap_coder_explore, cheap_coder_implement y cheap_coder_test en listTools", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);

    expect(names).toContain("cheap_coder_ping");
    expect(names).toContain("cheap_coder_explore");
    expect(names).toContain("cheap_coder_implement");
    expect(names).toContain("cheap_coder_test");
  });

  it("cheap_coder_ping responde con eco del mensaje enviado", async () => {
    const result = await client.callTool({
      name: "cheap_coder_ping",
      arguments: { message: "hola" },
    });

    expect(result.isError).toBeFalsy();
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content).toHaveLength(1);
    expect(content[0].type).toBe("text");
    expect(content[0].text).toMatch(/^hola \(/);
  });

  it("cheap_coder_ping usa 'pong' por defecto sin argumento message", async () => {
    const result = await client.callTool({
      name: "cheap_coder_ping",
      arguments: {},
    });

    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0].text).toMatch(/^pong \(/);
  });
});
