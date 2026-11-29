/**
 * FactQL client: `ask()` calls `POST /query`, `stream()` calls
 * `POST /clients/{clientId}/ask/stream`, `whoami()` calls `GET /whoami`.
 * Zero dependencies; needs a global `fetch` (Node 18+, browsers, edge runtimes).
 */

export const DEFAULT_BASE_URL = "https://api.factql.ai";

export interface FactQLOptions {
  /** Your FactQL API key. An ask-only key is enough for `ask()` and `stream()`. */
  apiKey: string;
  /** Default `https://api.factql.ai`. */
  baseUrl?: string;
  /** Sent as `X-End-User-Id` on every call: a stable, opaque id for the person asking. */
  endUserId?: string;
}

export interface AskOptions {
  /** The workspace to ask. Keys bound to a workspace don't need it. */
  workspaceId?: string;
  /** Overrides the client's `endUserId` for this call. */
  endUserId?: string;
  /** English variant for the answer's wording: `"en-GB"` or `"en-US"`. Rows are never localised. */
  locale?: string;
  /** Write the query without running it. */
  dryRun?: boolean;
  /** Sent as `X-Tenant-ID`: only for account-level keys that reach several tenants. */
  tenantId?: string;
  signal?: AbortSignal;
}

export interface StreamOptions {
  /** Your tenant id, from `whoami()` (`client_id`). */
  clientId: string;
  workspaceId?: string;
  /** Continue this chat. Leave both this and `newSession` out to use the person's default chat. */
  sessionId?: string;
  /** Start a new chat with this question. Can't be combined with `sessionId`. */
  newSession?: boolean;
  endUserId?: string;
  locale?: string;
  signal?: AbortSignal;
}

export interface Lineage {
  tables?: string[];
  measures?: string[];
  period?: string | null;
  filters?: string[];
  grouped_by?: string[];
  row_limit?: number | null;
  /** One-line summary, e.g. "Computed SUM(revenue); from orders; broken down by region." */
  text?: string;
  [key: string]: unknown;
}

export interface ResultData {
  columns: string[];
  rows: unknown[][];
}

/**
 * The `POST /query` body. Fields beyond these can appear; new ones may be added.
 * `result` is `"success"` for an answer, or another value when there is none
 * (for example `"error"`, `"needs_clarification"`, `"out_of_scope"`).
 */
export interface AskResult {
  /**
   * Added by this client: `true` when FactQL chose not to answer rather than guess
   * (`kind: "decline"`). Not thrown. Any other `result: "error"` is a failure, not a decline.
   */
  declined: boolean;
  /** How the question was answered: `text2sql`, `analytics` or `rag`. */
  type?: string;
  result?: string;
  /** The query that ran. */
  sql?: string;
  data?: ResultData;
  /** Describes only the rows returned. Safe to show to your user. On a decline, says why. */
  explanation?: string;
  /** The answer text for questions answered from documents (`type: "rag"`). */
  answer?: string;
  /** Cited documents for `type: "rag"`. */
  sources?: Array<{ doc_id: string; similarity?: number; preview?: string; [key: string]: unknown }>;
  lineage?: Lineage;
  /** Only on a total question: `data` holds the total, this holds the per-group rows. */
  breakdown?: ResultData & { sql?: string };
  total_rows?: number;
  verification?: { status: string; metrics?: string[]; reason?: string };
  /** On a decline: why FactQL chose not to answer, e.g. `"no_safe_sql"`. */
  decline_reason?: string;
  kind?: string;
  error?: string;
  error_type?: string;
  suggestions?: unknown[];
  clarification_request?: string;
  locale?: string;
  budget_alerts?: Array<Record<string, unknown>>;
  /** Quote it when you contact support. */
  trace_id?: string;
  [key: string]: unknown;
}

export interface WhoamiWorkspace {
  workspace_id: string;
  name: string | null;
  slug: string | null;
  has_data: boolean;
}

/** The `GET /whoami` body: what the key is and where it points. */
export interface Whoami {
  key: { prefix?: string; name?: string; environment?: string; scope?: string };
  account: { type: string | null; plan: string | null };
  client_id: string | null;
  workspace_id: string | null;
  workspace: WhoamiWorkspace | null;
  workspaces: WhoamiWorkspace[];
  tenants: Array<{ client_id: string; name: string | null; has_data: boolean }>;
  plan_limits: Record<string, unknown> | null;
  sample: boolean;
  has_data: boolean;
  [key: string]: unknown;
}

export interface StreamResultData extends Partial<ResultData> {
  total_rows?: number;
  truncated?: boolean;
  lineage?: Lineage;
  sql?: string;
  explanation?: string;
  [key: string]: unknown;
}

export interface StreamErrorData {
  message?: string;
  error?: string;
  kind?: string;
  decline_reason?: string;
  suggestions?: unknown[];
  status?: number;
  [key: string]: unknown;
}

export interface StreamDoneData {
  agent?: string;
  duration_ms?: number;
  session_id?: string;
  [key: string]: unknown;
}

/** Assembled by this client from the events above once the stream ends. Always the last item. */
export interface StreamFinal {
  /** `true` when FactQL chose not to answer (`kind: "decline"`). A failure sets `error` and leaves this `false`. */
  declined: boolean;
  sessionId?: string;
  /** The query that ran. */
  sql?: string;
  columns?: string[];
  rows?: unknown[][];
  lineage?: Lineage;
  explanation?: string;
  /** The last `error` event: a decline or a failure. */
  error?: StreamErrorData;
  /** The last `done` event. */
  done?: StreamDoneData;
}

/** Known events. Other event names (e.g. `typo_corrections`) can appear; ignore what you don't use. */
export type StreamEvent =
  | { event: "session"; data: { session_id: string } }
  | { event: "status"; data: { stage: string; message?: string; agent?: string; trace_id?: string } }
  | { event: "thinking"; data: { content: string } }
  | { event: "sql"; data: { sql: string } }
  | { event: "result"; data: StreamResultData }
  | { event: "explanation"; data: { text: string } }
  | { event: "error"; data: StreamErrorData }
  | { event: "done"; data: StreamDoneData }
  | { event: "final"; data: StreamFinal };

// ---------------------------------------------------------------- errors

/** Any non-2xx response. `code` is the body's `detail.error` when it has one. */
export class FactQLError extends Error {
  readonly status: number;
  readonly code?: string;
  /** Seconds from the `Retry-After` header, when present. */
  readonly retryAfter?: number;
  /** The parsed response body (or its text). */
  readonly body: unknown;

  constructor(status: number, message: string, opts: { code?: string; retryAfter?: number; body?: unknown } = {}) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.code = opts.code;
    this.retryAfter = opts.retryAfter;
    this.body = opts.body;
  }
}
/** 401: the key is missing, invalid or revoked. Don't retry; fix the key. */
export class AuthenticationError extends FactQLError {}
/** 402: a spend cap is reached. Don't retry until it resets or is raised. */
export class SpendCapError extends FactQLError {}
/** 429: too many requests (or the plan quota). Wait `retryAfter` seconds. */
export class RateLimitError extends FactQLError {}
/** 503: the answering service is briefly unavailable. Retry after `retryAfter` seconds. */
export class UnavailableError extends FactQLError {}

const ERRORS: Record<number, typeof FactQLError> = {
  401: AuthenticationError,
  402: SpendCapError,
  429: RateLimitError,
  503: UnavailableError,
};

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value.trim());
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/** The error for a status and body (`{detail: "..."}` or `{detail: {error, message}}`). */
export function errorFor(status: number, body: unknown, headers?: Headers): FactQLError {
  const detail = isObject(body) && "detail" in body ? body.detail : body;
  const code = isObject(detail) && typeof detail.error === "string" ? detail.error : headers?.get("x-factql-reason") ?? undefined;
  const message =
    typeof detail === "string" ? detail
    : isObject(detail) && typeof detail.message === "string" ? detail.message
    : code ?? `HTTP ${status}`;
  const Cls = ERRORS[status] ?? FactQLError;
  return new Cls(status, message, { code, retryAfter: parseRetryAfter(headers?.get("retry-after") ?? null), body });
}

/** FactQL chose not to answer rather than guess. Same rule as the FactQL MCP server. */
function isDecline(d: { kind?: unknown; decline_reason?: unknown }): boolean {
  return d.kind === "decline" || !!d.decline_reason;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// ---------------------------------------------------------------- SSE

/** Parse a `text/event-stream` body into `{event, data}` pairs (`data` is the raw string). */
export async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let event = "";
  let data: string[] = [];
  let finished = false;
  try {
    while (!finished) {
      const { value, done } = await reader.read();
      finished = done;
      buf += done ? decoder.decode() : decoder.decode(value, { stream: true });
      // A trailing "\r" may be the first half of "\r\n": hold it for the next chunk.
      const hold = !done && buf.endsWith("\r");
      const lines = (hold ? buf.slice(0, -1) : buf).split(/\r\n|\r|\n/);
      buf = lines.pop()! + (hold ? "\r" : "");
      for (const line of lines) {
        if (line === "") {
          if (data.length) yield { event: event || "message", data: data.join("\n") };
          event = "";
          data = [];
          continue;
        }
        if (line.startsWith(":")) continue; // comment / keep-alive ping
        const i = line.indexOf(":");
        const field = i < 0 ? line : line.slice(0, i);
        let val = i < 0 ? "" : line.slice(i + 1);
        if (val.startsWith(" ")) val = val.slice(1);
        if (field === "event") event = val;
        else if (field === "data") data.push(val);
      }
    }
    // Per the SSE spec, an event without its closing blank line at EOF is dropped.
  } finally {
    if (!finished) await reader.cancel().catch(() => {});
  }
}

// ---------------------------------------------------------------- client

export class FactQL {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly endUserId?: string;

  constructor({ apiKey, baseUrl = DEFAULT_BASE_URL, endUserId }: FactQLOptions) {
    if (!apiKey) throw new TypeError("FactQL: apiKey is required");
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.endUserId = endUserId;
  }

  /** Ask one stateless question (`POST /query`). A decline is a normal result with `declined: true`. */
  async ask(question: string, opts: AskOptions = {}): Promise<AskResult> {
    const res = await this.request("/query", {
      method: "POST",
      headers: this.headers(opts.endUserId, opts.tenantId ? { "X-Tenant-ID": opts.tenantId } : {}),
      body: JSON.stringify({
        q: question,
        ...(opts.workspaceId && { workspace_id: opts.workspaceId }),
        ...(opts.locale && { locale: opts.locale }),
        ...(opts.dryRun && { dry_run: true }),
      }),
      signal: opts.signal,
    });
    const body = (await res.json()) as Omit<AskResult, "declined">;
    return { ...body, declined: isDecline(body) };
  }

  /** What this key is and where it points: tenant (`client_id`), workspaces, plan (`GET /whoami`). */
  async whoami(opts: { signal?: AbortSignal } = {}): Promise<Whoami> {
    const res = await this.request("/whoami", { headers: this.headers(), signal: opts.signal });
    return (await res.json()) as Whoami;
  }

  /**
   * Ask inside a conversation and stream the answer (`POST /clients/{clientId}/ask/stream`).
   * Yields each server event, then one `final` event this client assembles.
   * An `error` event carrying `status` 402 or 429 (spend cap, too many answers in flight)
   * is thrown as `SpendCapError` / `RateLimitError`, like `ask()`.
   */
  async *stream(question: string, opts: StreamOptions): AsyncGenerator<StreamEvent> {
    if (!opts?.clientId) throw new TypeError("FactQL.stream: clientId is required (see whoami().client_id)");
    const res = await this.request(`/clients/${encodeURIComponent(opts.clientId)}/ask/stream`, {
      method: "POST",
      headers: this.headers(opts.endUserId, { Accept: "text/event-stream" }),
      body: JSON.stringify({
        query: question,
        ...(opts.workspaceId && { workspace_id: opts.workspaceId }),
        ...(opts.sessionId && { session_id: opts.sessionId }),
        ...(opts.newSession && { new_session: true }),
        ...(opts.locale && { locale: opts.locale }),
      }),
      signal: opts.signal,
    });
    if (!res.body) throw new FactQLError(res.status, "Empty stream body");

    const final: StreamFinal = { declined: false };
    for await (const raw of parseSSE(res.body)) {
      const data = parseJson(raw.data);
      const d = (isObject(data) ? data : {}) as Record<string, any>;
      switch (raw.event) {
        case "session": final.sessionId = d.session_id; break;
        case "sql": final.sql = d.sql; break;
        case "explanation": final.explanation = d.text; break;
        case "result":
          final.columns = d.columns ?? final.columns;
          final.rows = d.rows ?? final.rows;
          final.lineage = d.lineage ?? final.lineage;
          final.sql ??= d.sql;
          final.explanation ??= d.explanation;
          if (d.result === "error" && isDecline(d)) final.declined = true;
          break;
        case "done":
          final.done = d;
          final.sessionId = d.session_id ?? final.sessionId;
          break;
        case "error":
          if (d.status === 402 || d.status === 429) throw errorFor(d.status, { detail: d });
          final.declined = isDecline(d);
          final.error = d;
          break;
      }
      yield { event: raw.event, data } as StreamEvent;
    }
    yield { event: "final", data: final };
  }

  private headers(endUserId = this.endUserId, extra: Record<string, string> = {}): Record<string, string> {
    return {
      "X-API-Key": this.apiKey,
      "Content-Type": "application/json",
      ...(endUserId && { "X-End-User-Id": endUserId }),
      ...extra,
    };
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const res = await fetch(this.baseUrl + path, init);
    if (!res.ok) throw errorFor(res.status, parseJson(await res.text()), res.headers);
    return res;
  }
}
