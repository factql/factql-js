// Tests run against the built package (dist/) through its own "exports" map.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  FactQL,
  FactQLError,
  AuthenticationError,
  SpendCapError,
  RateLimitError,
  UnavailableError,
  parseSSE,
} from "@factql/factql";
import { factqlTool, factqlFunction, inputSchema, runTool, DECLINED_NOTE } from "@factql/factql/tool";
import { factqlAiTool } from "@factql/factql/ai";

const KEY = "fl_test_key";
let calls;

/** Replace global fetch; `respond(url, init)` returns a Response. */
function mockFetch(respond) {
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : undefined });
    return respond(String(url), init);
  };
}
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A body that delivers `chunks` (strings) one read at a time. */
function chunkedBody(chunks, { onCancel, signal } = {}) {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    start(c) {
      signal?.addEventListener("abort", () => c.error(signal.reason));
    },
    pull(c) {
      if (i < chunks.length) c.enqueue(typeof chunks[i] === "string" ? enc.encode(chunks[i++]) : chunks[i++]);
      else if (!signal) c.close();
    },
    cancel: onCancel,
  });
}
const sse = (chunks, opts) => new Response(chunkedBody(chunks, opts), { headers: { "content-type": "text/event-stream" } });

async function collect(iter) {
  const out = [];
  for await (const x of iter) out.push(x);
  return out;
}

beforeEach(() => {
  calls = [];
});

// ------------------------------------------------------------------ ask()

const ANSWER = {
  type: "text2sql",
  result: "success",
  sql: "SELECT region, SUM(revenue) AS total_revenue FROM orders GROUP BY region",
  data: { columns: ["region", "total_revenue"], rows: [["North", 43148.0], ["South", 41223.0]] },
  explanation: "North leads with 43,148, followed by South (41,223).",
  lineage: { tables: ["orders"], measures: ["SUM(revenue)"], grouped_by: ["region"], text: "Computed SUM(revenue); from orders; broken down by region." },
  trace_id: "c5f50cff",
};

const DECLINE = {
  type: "text2sql",
  result: "error",
  kind: "decline",
  error: "Invalid or unsafe SQL generated",
  error_type: "QUERY_ERROR",
  decline_reason: "no_safe_sql",
  explanation: "I couldn't find data that answers this. Try naming the table or column you mean.",
  trace_id: "c5f50cff",
};

test("ask: posts to /query and returns the answer", async () => {
  mockFetch(() => json(ANSWER));
  const fq = new FactQL({ apiKey: KEY, baseUrl: "https://example.test/", endUserId: "u-1" });
  const r = await fq.ask("Revenue by region?", { workspaceId: "ws-1", locale: "en-US", endUserId: "u-2" });

  assert.equal(calls[0].url, "https://example.test/query");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["X-API-Key"], KEY);
  assert.equal(calls[0].init.headers["X-End-User-Id"], "u-2");
  assert.deepEqual(calls[0].body, { q: "Revenue by region?", workspace_id: "ws-1", locale: "en-US" });

  assert.equal(r.declined, false);
  assert.equal(r.result, "success");
  assert.equal(r.sql, ANSWER.sql);
  assert.deepEqual(r.data, ANSWER.data);
  assert.equal(r.lineage.text, ANSWER.lineage.text);
  assert.equal(r.trace_id, "c5f50cff");
});

test("ask: sends only what was given; dryRun and tenantId map to the API's names", async () => {
  mockFetch(() => json(ANSWER));
  await new FactQL({ apiKey: KEY }).ask("q", { dryRun: true, tenantId: "t-9" });
  assert.equal(calls[0].url, "https://api.factql.ai/query");
  assert.deepEqual(calls[0].body, { q: "q", dry_run: true });
  assert.equal(calls[0].init.headers["X-Tenant-ID"], "t-9");
  assert.equal("X-End-User-Id" in calls[0].init.headers, false);
});

test("ask: a decline is a normal result, not an exception", async () => {
  mockFetch(() => json(DECLINE));
  const r = await new FactQL({ apiKey: KEY }).ask("What's the weather?");
  assert.equal(r.declined, true);
  assert.equal(r.decline_reason, "no_safe_sql");
  assert.equal(r.explanation, DECLINE.explanation);
});

test("ask: a failure is not a decline", async () => {
  mockFetch(() => json({ type: "text2sql", result: "error", error: "Error in text2sql agent. Trace: abc" }));
  const client = new FactQL({ apiKey: KEY });
  const r = await client.ask("q");
  assert.equal(r.declined, false);
  assert.equal(r.result, "error");
  const out = await runTool(client, { question: "q" });
  assert.equal(out.declined, false);
  assert.equal(out.result, "error");
  assert.match(out.note, /do not supply a figure/);
});

test("ask: a clarifying question is not a decline", async () => {
  mockFetch(() => json({ type: "text2sql", result: "needs_clarification", explanation: "Which table?" }));
  const r = await new FactQL({ apiKey: KEY }).ask("it");
  assert.equal(r.declined, false);
  assert.equal(r.result, "needs_clarification");
});

test("constructor: apiKey is required", () => {
  assert.throws(() => new FactQL({ apiKey: "" }), TypeError);
});

// ------------------------------------------------------------------ errors

test("errors: 401 -> AuthenticationError with the detail sentence", async () => {
  mockFetch(() => json({ detail: "Invalid or revoked API key" }, 401));
  const err = await new FactQL({ apiKey: KEY }).ask("q").catch((e) => e);
  assert.ok(err instanceof AuthenticationError && err instanceof FactQLError);
  assert.equal(err.name, "AuthenticationError");
  assert.equal(err.status, 401);
  assert.equal(err.message, "Invalid or revoked API key");
  assert.equal(err.code, undefined);
});

test("errors: 402 -> SpendCapError with the body's error code", async () => {
  const detail = { error: "budget_exceeded", message: "You've reached the free plan's $10 monthly spend cap." };
  mockFetch(() => json({ detail }, 402));
  const err = await new FactQL({ apiKey: KEY }).ask("q").catch((e) => e);
  assert.ok(err instanceof SpendCapError);
  assert.equal(err.code, "budget_exceeded");
  assert.equal(err.message, detail.message);
  assert.deepEqual(err.body, { detail });
});

test("errors: 429 -> RateLimitError with retryAfter from Retry-After seconds", async () => {
  mockFetch(() =>
    json({ detail: { error: "Rate limit exceeded", message: "Retry in 17s.", retry_after: 17 } }, 429, { "Retry-After": "17" }),
  );
  const err = await new FactQL({ apiKey: KEY }).ask("q").catch((e) => e);
  assert.ok(err instanceof RateLimitError);
  assert.equal(err.retryAfter, 17);
  assert.equal(err.message, "Retry in 17s.");
});

test("errors: 429 quota body and an HTTP-date Retry-After", async () => {
  const at = new Date(Date.now() + 90_000).toUTCString();
  mockFetch(() => json({ detail: { error: "quota_exceeded", plan: "free", limit: 1000 } }, 429, { "Retry-After": at }));
  const err = await new FactQL({ apiKey: KEY }).ask("q").catch((e) => e);
  assert.ok(err instanceof RateLimitError);
  assert.equal(err.code, "quota_exceeded");
  assert.ok(err.retryAfter >= 88 && err.retryAfter <= 90, `retryAfter ${err.retryAfter}`);
});

test("errors: 503 -> UnavailableError with retryAfter", async () => {
  mockFetch(() =>
    json({ detail: { error: "llm_unavailable", message: "Retry in a moment." } }, 503, { "Retry-After": "30" }),
  );
  const err = await new FactQL({ apiKey: KEY }).ask("q").catch((e) => e);
  assert.ok(err instanceof UnavailableError);
  assert.equal(err.code, "llm_unavailable");
  assert.equal(err.retryAfter, 30);
});

test("errors: other statuses -> FactQLError; 422 no-data reason comes from the header", async () => {
  mockFetch(() =>
    json({ detail: "This workspace has no data yet." }, 422, { "X-FactQL-Reason": "no_data" }),
  );
  const err = await new FactQL({ apiKey: KEY }).ask("q").catch((e) => e);
  assert.equal(err.constructor, FactQLError);
  assert.equal(err.status, 422);
  assert.equal(err.code, "no_data");
  assert.equal(err.retryAfter, undefined);
});

test("errors: a non-JSON body still becomes a FactQLError", async () => {
  mockFetch(() => new Response("Bad gateway", { status: 502 }));
  const err = await new FactQL({ apiKey: KEY }).ask("q").catch((e) => e);
  assert.equal(err.status, 502);
  assert.equal(err.message, "Bad gateway");
});

// ------------------------------------------------------------------ whoami()

test("whoami: GET /whoami with the key", async () => {
  mockFetch(() => json({ client_id: "c-1", workspace_id: "ws-1", has_data: true }));
  const me = await new FactQL({ apiKey: KEY }).whoami();
  assert.equal(calls[0].url, "https://api.factql.ai/whoami");
  assert.equal(calls[0].init.method, undefined);
  assert.equal(calls[0].init.headers["X-API-Key"], KEY);
  assert.equal(me.client_id, "c-1");
});

// ------------------------------------------------------------------ SSE

test("parseSSE: CRLF split across chunks, multi-line data, comments, UTF-8 split mid-character", async () => {
  const bytes = new TextEncoder().encode("é");
  const events = await collect(
    parseSSE(
      chunkedBody([
        ": ping\r\n\r\n",
        "event: status\r",
        "\ndata: {\"stage\":\r\ndata: \"routing\"}\r\n\r\n",
        "data: plain\n\n",
        "event: x\rdata: ",
        bytes.subarray(0, 1),
        bytes.subarray(1),
        "\r\r",
        "event: lost\ndata: no blank line at EOF",
      ]),
    ),
  );
  assert.deepEqual(events, [
    { event: "status", data: '{"stage":\n"routing"}' },
    { event: "message", data: "plain" },
    { event: "x", data: "é" },
  ]);
});

const STREAM = [
  'event: session\r\ndata: {"session_id": "s-1"}\r\n\r\n',
  'event: status\r\ndata: {"stage": "generating_sql", "message": "Generating SQL..."}\r\n\r\n',
  ": ping - 2026-11-29 10:00:00\r\n\r\n",
  'event: thinking\r\ndata: {"content": "Revenue"}\r\n\r\n',
  'event: sql\r\ndata: {"sql": "SELECT month, SUM(revenue) AS revenue FROM orders GROUP BY month"}\r\n\r\n',
  'event: result\r\ndata: {"columns": ["month", "revenue"], "rows": [["2026-06-01", 184320.5]], "total_rows": 1, "truncated": false, ',
  '"lineage": {"tables": ["orders"], "text": "Computed SUM(revenue); from orders."}}\r\n\r\n',
  'event: explanation\r\ndata: {"text": "Revenue was 184,320.50 in June."}\r\n\r\n',
  'event: done\r\ndata: {"agent": "text2sql"}\r\n\r\n',
  'event: done\r\ndata: {"agent": "text2sql", "duration_ms": 4210, "session_id": "s-1", "output_mode": "both"}\r\n\r\n',
];

test("stream: posts the conversation body and yields every event, then a final", async () => {
  mockFetch(() => sse(STREAM));
  const fq = new FactQL({ apiKey: KEY, endUserId: "user-4821" });
  const events = await collect(fq.stream("Revenue by month?", { clientId: "acme/x", sessionId: "s-1", locale: "en-GB" }));

  assert.equal(calls[0].url, "https://api.factql.ai/clients/acme%2Fx/ask/stream");
  assert.equal(calls[0].init.headers.Accept, "text/event-stream");
  assert.equal(calls[0].init.headers["X-End-User-Id"], "user-4821");
  assert.deepEqual(calls[0].body, { query: "Revenue by month?", session_id: "s-1", locale: "en-GB" });

  assert.deepEqual(
    events.map((e) => e.event),
    ["session", "status", "thinking", "sql", "result", "explanation", "done", "done", "final"],
  );
  assert.deepEqual(events[1].data, { stage: "generating_sql", message: "Generating SQL..." });

  const final = events.at(-1).data;
  assert.equal(final.declined, false);
  assert.equal(final.sessionId, "s-1");
  assert.equal(final.sql, "SELECT month, SUM(revenue) AS revenue FROM orders GROUP BY month");
  assert.deepEqual(final.columns, ["month", "revenue"]);
  assert.deepEqual(final.rows, [["2026-06-01", 184320.5]]);
  assert.equal(final.lineage.text, "Computed SUM(revenue); from orders.");
  assert.equal(final.explanation, "Revenue was 184,320.50 in June.");
  assert.equal(final.done.duration_ms, 4210, "final.done is the last done event");
});

test("stream: an error event is a decline in the final payload", async () => {
  mockFetch(() =>
    sse([
      'event: error\ndata: {"message": "I couldn\'t find data that answers this.", "kind": "decline", "decline_reason": "no_safe_sql"}\n\n',
      'event: done\ndata: {"agent": "text2sql", "duration_ms": 900}\n\n',
    ]),
  );
  const events = await collect(new FactQL({ apiKey: KEY }).stream("?", { clientId: "c", newSession: true }));
  assert.deepEqual(calls[0].body, { query: "?", new_session: true });
  const final = events.at(-1).data;
  assert.equal(final.declined, true);
  assert.equal(final.error.decline_reason, "no_safe_sql");
});

test("stream: an error event without kind is a failure, not a decline", async () => {
  mockFetch(() => sse(['event: error\ndata: {"message": "Error in text2sql agent. Trace: abc"}\n\n']));
  const events = await collect(new FactQL({ apiKey: KEY }).stream("?", { clientId: "c" }));
  const final = events.at(-1).data;
  assert.equal(final.declined, false);
  assert.match(final.error.message, /Trace/);
});

test("stream: a spend-cap error event is thrown as SpendCapError", async () => {
  mockFetch(() =>
    sse([
      'event: error\ndata: {"error": "budget_exceeded", "status": 402, "message": "Cap reached."}\n\n',
      'event: done\ndata: {"agent": "none", "budget_blocked": true}\n\n',
    ]),
  );
  const err = await collect(new FactQL({ apiKey: KEY }).stream("q", { clientId: "c" })).catch((e) => e);
  assert.ok(err instanceof SpendCapError);
  assert.equal(err.code, "budget_exceeded");
  assert.equal(err.message, "Cap reached.");
});

test("stream: an HTTP error before the stream starts is thrown", async () => {
  mockFetch(() => json({ detail: "Too many requests" }, 429, { "Retry-After": "5" }));
  const err = await collect(new FactQL({ apiKey: KEY }).stream("q", { clientId: "c" })).catch((e) => e);
  assert.ok(err instanceof RateLimitError);
  assert.equal(err.retryAfter, 5);
});

test("stream: clientId is required", async () => {
  await assert.rejects(collect(new FactQL({ apiKey: KEY }).stream("q", {})), TypeError);
});

test("stream: AbortSignal is passed to fetch and stops the iteration", async () => {
  const ac = new AbortController();
  mockFetch((_url, init) => sse(['event: status\ndata: {"stage": "routing"}\n\n'], { signal: init.signal }));
  const seen = [];
  const err = await (async () => {
    for await (const e of new FactQL({ apiKey: KEY }).stream("q", { clientId: "c", signal: ac.signal })) {
      seen.push(e.event);
      ac.abort();
    }
  })().catch((e) => e);
  assert.equal(calls[0].init.signal, ac.signal);
  assert.deepEqual(seen, ["status"]);
  assert.equal(err.name, "AbortError");
});

test("stream: breaking out early cancels the response body", async () => {
  let cancelled = false;
  mockFetch(() => sse(STREAM, { onCancel: () => (cancelled = true) }));
  for await (const e of new FactQL({ apiKey: KEY }).stream("q", { clientId: "c" })) {
    if (e.event === "session") break;
  }
  assert.equal(cancelled, true);
});

// ------------------------------------------------------------------ tool adapters

test("tool: definitions share one JSON schema", () => {
  assert.equal(factqlTool.name, "factql_ask");
  assert.equal(factqlTool.input_schema, inputSchema);
  assert.equal(factqlFunction.parameters, inputSchema);
  assert.deepEqual(inputSchema.required, ["question"]);
  assert.equal(JSON.stringify(factqlTool).includes("parameters"), false);
});

test("runTool: caps rows, says so, and keeps the query and lineage", async () => {
  const rows = Array.from({ length: 120 }, (_, i) => [i]);
  mockFetch(() => json({ ...ANSWER, data: { columns: ["n"], rows } }));
  const out = await runTool(new FactQL({ apiKey: KEY }), { question: "numbers" }, { workspaceId: "ws-1", maxRows: 10 });
  assert.deepEqual(calls[0].body, { q: "numbers", workspace_id: "ws-1" });
  assert.equal(out.declined, false);
  assert.equal(out.rows.length, 10);
  assert.equal(out.row_count, 120);
  assert.equal(out.note, "Showing the first 10 of 120 rows.");
  assert.equal(out.query, ANSWER.sql);
  assert.equal(out.answer, ANSWER.explanation);
  assert.equal(out.lineage, ANSWER.lineage.text);
});

test("runTool: uses total_rows when FactQL returned a sample", async () => {
  mockFetch(() => json({ ...ANSWER, result: "large_dataset", total_rows: 1284 }));
  const out = await runTool(new FactQL({ apiKey: KEY }), { question: "all orders" });
  assert.equal(out.rows.length, 2);
  assert.equal(out.row_count, 1284);
  assert.equal(out.note, "Showing the first 2 of 1284 rows.");
});

test("runTool: a document answer uses `answer`, not the explanation", async () => {
  mockFetch(() => json({ type: "rag", result: "success", answer: "The refund window is 30 days.", explanation: "Answer based on 2 documents." }));
  const out = await runTool(new FactQL({ apiKey: KEY }), { question: "refund window?" });
  assert.equal(out.answer, "The refund window is 30 days.");
  assert.equal("rows" in out, false);
});

test("runTool: a decline tells the model not to guess", async () => {
  mockFetch(() => json(DECLINE));
  const out = await runTool(new FactQL({ apiKey: KEY }), { question: "weather?" });
  assert.deepEqual(out, {
    declined: true,
    reason: DECLINE.explanation,
    decline_reason: "no_safe_sql",
    note: DECLINED_NOTE,
  });
});

test("factql/ai: execute runs the same tool call with the SDK's abort signal", async () => {
  mockFetch(() => json(DECLINE));
  const t = factqlAiTool(new FactQL({ apiKey: KEY }), { workspaceId: "ws-1" });
  assert.equal(typeof t.description, "string");
  const ac = new AbortController();
  const out = await t.execute({ question: "weather?" }, { toolCallId: "1", messages: [], abortSignal: ac.signal });
  assert.equal(out.declined, true);
  assert.equal(calls[0].init.signal, ac.signal);
  assert.deepEqual(calls[0].body, { q: "weather?", workspace_id: "ws-1" });
});
