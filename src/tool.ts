/**
 * FactQL as a tool for any tool-calling model: a plain JSON-schema definition
 * plus `runTool()` to execute a call and return a model-friendly object.
 */
import type { FactQL } from "./index.js";

export const TOOL_NAME = "factql_ask";

export const TOOL_DESCRIPTION =
  "Ask a plain-English question about the connected business data. FactQL runs a read-only query, " +
  "checks the result, and returns the answer with the query that ran, the rows and the lineage. " +
  "Each call is stateless: restate the subject in follow-up questions. If the result is declined, " +
  "tell the user the reason and do not supply a figure yourself.";

/** JSON Schema for the tool's input. */
export const inputSchema = {
  type: "object",
  properties: {
    question: {
      type: "string",
      description: "The question, in plain English, with its subject spelled out (e.g. 'Top 5 customers by total spend in 2026').",
      minLength: 1,
      maxLength: 4096,
    },
  },
  required: ["question"],
  additionalProperties: false,
} as const;

/** For APIs whose tool definitions use `input_schema`. */
export const factqlTool = { name: TOOL_NAME, description: TOOL_DESCRIPTION, input_schema: inputSchema };

/** For APIs whose function definitions use `parameters`. */
export const factqlFunction = { name: TOOL_NAME, description: TOOL_DESCRIPTION, parameters: inputSchema };

export interface ToolArgs {
  question: string;
}

export interface RunToolOptions {
  /** The workspace to ask; set by your app, not by the model. */
  workspaceId?: string;
  endUserId?: string;
  locale?: string;
  /** Most rows to hand the model. Default 50. */
  maxRows?: number;
  signal?: AbortSignal;
}

export type ToolOutput =
  | { declined: true; reason: string; decline_reason?: string; note: string }
  | {
      declined: false;
      result?: string;
      /** Why there is no answer, when `result` is `"error"`. */
      reason?: string;
      answer?: string;
      query?: string;
      columns?: string[];
      rows?: unknown[][];
      row_count?: number;
      lineage?: string;
      suggestions?: unknown[];
      note?: string;
    };

export const DECLINED_NOTE =
  "FactQL could not verify an answer, so it gave none rather than guess. This is deliberate, " +
  "not a tool failure: tell the user the reason and do not supply a figure yourself.";

export const ERROR_NOTE =
  "FactQL could not produce an answer to this question. Tell the user the reason and do not " +
  "supply a figure yourself.";

/** Run one tool call. HTTP errors (401, 402, 429, 503 ...) are thrown as `FactQLError`s. */
export async function runTool(client: FactQL, args: ToolArgs, opts: RunToolOptions = {}): Promise<ToolOutput> {
  const { maxRows = 50, ...askOpts } = opts;
  const r = await client.ask(args.question, askOpts);
  if (r.declined) {
    return {
      declined: true,
      reason: r.explanation ?? r.error ?? "FactQL could not answer this question.",
      ...(r.decline_reason && { decline_reason: r.decline_reason }),
      note: DECLINED_NOTE,
    };
  }
  if (r.result === "error") {
    return { declined: false, result: "error", reason: r.error ?? r.explanation ?? "FactQL failed.", note: ERROR_NOTE };
  }
  const rows = r.data?.rows ?? [];
  const out: ToolOutput = {
    declined: false,
    result: r.result,
    answer: r.answer ?? r.explanation,
    query: r.sql,
    lineage: r.lineage?.text,
  };
  if (r.data) {
    out.columns = r.data.columns;
    out.rows = rows.slice(0, maxRows);
    out.row_count = r.total_rows ?? rows.length;
    if (out.row_count > out.rows.length) out.note = `Showing the first ${out.rows.length} of ${out.row_count} rows.`;
  }
  if (r.suggestions?.length) out.suggestions = r.suggestions;
  return out;
}
