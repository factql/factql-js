/**
 * FactQL as a Vercel AI SDK tool. Needs the optional peer dependency `ai` (v5+).
 *
 *   import { factqlAiTool } from "@factql/factql/ai";
 *   tools: { factql: factqlAiTool(client, { workspaceId }) }
 */
import { jsonSchema, tool, type Tool } from "ai";
import type { FactQL } from "./index.js";
import { inputSchema, runTool, TOOL_DESCRIPTION, type RunToolOptions, type ToolArgs, type ToolOutput } from "./tool.js";

export function factqlAiTool(client: FactQL, opts: Omit<RunToolOptions, "signal"> = {}): Tool<ToolArgs, ToolOutput> {
  return tool({
    description: TOOL_DESCRIPTION,
    inputSchema: jsonSchema<ToolArgs>(inputSchema),
    execute: (args: ToolArgs, { abortSignal }: { abortSignal?: AbortSignal }) =>
      runTool(client, args, { ...opts, signal: abortSignal }),
  });
}
