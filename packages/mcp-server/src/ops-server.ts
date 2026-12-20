#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadTpaConfig } from '@tpa/core';
import {
  createOpsTools,
  createToolRuntimeContext,
  invokeBudgetedTool,
  type ToolRuntimeContext
} from './tool-registry.js';

export function buildOpsMcpServer(ctx: ToolRuntimeContext): McpServer {
  const server = new McpServer({
    name: 'tpa-ops-mcp',
    version: '0.1.0'
  });

  const tools = createOpsTools(ctx);
  for (const tool of tools) {
    server.tool(tool.name, tool.description, tool.inputShape, async (args) => {
      const out = await invokeBudgetedTool(tool, args, ctx.config.limits.maxResponseBytes);
      return {
        content: [{ type: 'text', text: out.text }]
      };
    });
  }

  return server;
}

export async function startOpsMcpServer(cwd: string = process.cwd()): Promise<void> {
  const { config, projectRoot } = loadTpaConfig(cwd);
  const ctx = await createToolRuntimeContext(projectRoot, config);
  const server = buildOpsMcpServer(ctx);
  const transport = new StdioServerTransport();

  const closed = new Promise<void>((resolveClose) => {
    transport.onclose = () => resolveClose();
    process.once('SIGINT', () => resolveClose());
    process.once('SIGTERM', () => resolveClose());
  });

  await server.connect(transport);
  await closed;
  await ctx.close();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startOpsMcpServer(process.env.TPA_CWD ?? process.cwd()).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
