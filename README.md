# @factql/factql

TypeScript client for the [FactQL](https://factql.ai/?ref=npm) API. FactQL is the harness around the model.

Ask a question about your data. FactQL runs the query, checks the result before you see an answer, and declines instead of guessing when it can't verify.

Every answer ships with the query that ran, the rows it returned and the lineage behind it. One API call. Works with Postgres, MySQL, DuckDB, uploaded CSV and XLSX files, and PDFs with cited answers.

Built for developers putting AI near real data: AI apps, agents and internal tools that can't afford a confident wrong number.

- Zero runtime dependencies. Uses the global `fetch` (Node 18+, browsers, edge runtimes).
- ESM with TypeScript types.
- Tool adapters for any tool-calling model, plus one for the Vercel AI SDK.

## Install

```sh
npm install @factql/factql
```

## Quickstart

This runs as-is on FactQL's public sample data (a film-rental database). Swap in your own key from [factql.ai](https://factql.ai/?ref=npm) to ask about your data.

```js
import { FactQL } from "@factql/factql";

const sample = await (await fetch("https://api.factql.ai/sample")).json();
const factql = new FactQL({ apiKey: sample.api_key, endUserId: "readme-demo" });

const res = await factql.ask(sample.suggested_questions[0], { workspaceId: sample.workspace_id });
if (res.result === "success") console.log(res.explanation, res.sql, res.data?.rows, res.lineage?.text);
else console.log("No answer:", res.explanation ?? res.error);
```

The sample key can only ask questions and is limited to a few a minute per IP address.

## What `ask()` returns

`ask()` calls `POST /query`. Each call stands alone: restate the subject in follow-up questions, or use [`stream()`](#streaming-conversations) for a conversation.

| Field | What it is |
|---|---|
| `declined` | Added by this client. `true` when FactQL chose not to answer rather than guess (`kind: "decline"`). A `result` of `"error"` without it is a failure. |
| `result` | `"success"`, or another value when there is no data answer, such as `"needs_clarification"`. |
| `type` | How the question was answered: `text2sql`, `analytics` or `rag`. |
| `sql` | The query that ran. |
| `data` | `{ columns, rows }`, rows in column order. |
| `explanation` | Describes only the rows returned. Safe to show to your user. |
| `answer` | The answer text for questions answered from documents (`type: "rag"`), with `sources`. |
| `lineage` | Tables, measures, period, filters and groupings behind the numbers, with a one-line `text` summary. |
| `breakdown` | Only on a total question: `data` holds the total, `breakdown` the per-group rows. |
| `trace_id` | Quote it when you contact support. |

Responses can carry more fields than these, and new ones may be added. The types allow for that.

## Declines

When the data can't answer a question, FactQL says so instead of guessing. That is a normal result (HTTP 200), not an exception:

```js
const res = await factql.ask("What will the weather be tomorrow?");
if (res.declined) {
  showToUser(res.explanation);  // written for your user
  console.log(res.decline_reason); // e.g. "no_safe_sql", when FactQL gives one
}
```

Don't retry a declined question unchanged; the answer will be the same. A `result: "error"` with `declined: false` is a failure, not a decline: show `res.error`, and trying again later may work.

## Errors

Anything other than a 2xx response is thrown as a `FactQLError` (or a subclass), carrying `status`, the body's error `code` when it has one, `retryAfter` in seconds when the response sent `Retry-After`, and the parsed `body`.

| Status | Class | Meaning |
|---|---|---|
| 401 | `AuthenticationError` | The key is missing, invalid or revoked. Don't retry; fix the key. |
| 402 | `SpendCapError` | A spend cap is reached (`code: "budget_exceeded"`). Don't retry until it resets or is raised. |
| 429 | `RateLimitError` | Too many requests. Wait `retryAfter` seconds. |
| 503 | `UnavailableError` | The answering service is briefly unavailable. Retry after `retryAfter` seconds. |
| other | `FactQLError` | For example 403 (`code: "email_unverified"`, or the key can't reach this tenant) or 422 (`code: "no_data"` when the workspace has no data yet). |

```js
import { RateLimitError, SpendCapError } from "@factql/factql";

try {
  await factql.ask("Revenue by month this year?");
} catch (err) {
  if (err instanceof RateLimitError) await sleep((err.retryAfter ?? 2) * 1000); // then retry once
  else if (err instanceof SpendCapError) console.log(err.message);
  else throw err;
}
```

Retry only 429, 500 and 503. See [Limits and errors](https://docs.factql.ai/guides/limits-and-errors/).

## Streaming conversations

`stream()` calls `POST /clients/{clientId}/ask/stream`. FactQL remembers earlier questions in the chat, so "and last month?" is understood in context. It yields each server event as `{ event, data }` (`session`, `status`, `thinking`, `sql`, `result`, `explanation`, `error`, `done`), then one `final` event that this client assembles from them.

```js
const factql = new FactQL({ apiKey: process.env.FACTQL_API_KEY, endUserId: "user-4821" });
const { client_id } = await factql.whoami();

let sessionId;
for await (const e of factql.stream("Revenue by month this year?", { clientId: client_id, newSession: true })) {
  if (e.event === "status") console.log("…", e.data.message ?? e.data.stage);
  if (e.event === "final") {
    sessionId = e.data.sessionId;
    console.log(e.data.error ? e.data.error.message : e.data.explanation, e.data.rows);
  }
}
// Follow up in the same chat:
for await (const e of factql.stream("And last year?", { clientId: client_id, sessionId })) { /* … */ }
```

- `final` carries `declined`, `sessionId`, `sql` (the query that ran), `columns`, `rows`, `lineage`, `explanation`, the last `error` event and the last `done` event. The server can send `done` twice; use `final` and you don't have to track that.
- Once the stream has started, a decline or a failure arrives as an `error` event and lands in `final.error`; `final.declined` is `true` only for a decline. A spend cap or a "too many answers in flight" limit arrives as an `error` event carrying `status` 402 or 429; this client throws those as `SpendCapError` / `RateLimitError`, the same as `ask()`.
- Ask-only keys must send an end user id (`endUserId`) on this route. Each end user's chats are private to them.
- Pass `signal` to cancel. Breaking out of the loop closes the connection.

## Tool adapters

### Any tool-calling model: `@factql/factql/tool`

A plain JSON-schema tool definition and `runTool()`, which runs a call and returns an object a model can read: the answer, the query that ran, up to 50 rows, the lineage, and a clear note when FactQL declined so the model doesn't supply a figure itself.

```js
import { FactQL } from "@factql/factql";
import { factqlTool, factqlFunction, runTool } from "@factql/factql/tool";

const factql = new FactQL({ apiKey: process.env.FACTQL_API_KEY });

// Put one of these in your request's tool list, whichever shape your API takes:
factqlTool;     // { name, description, input_schema }
factqlFunction; // { name, description, parameters }

// When the model calls the tool, pass its parsed arguments ({ question }):
const output = await runTool(factql, toolCall.arguments, { workspaceId: "…", maxRows: 50 });
// Send JSON.stringify(output) back as the tool result.
```

The workspace is set by your app (`workspaceId`), not chosen by the model. HTTP errors are thrown as above.

### Vercel AI SDK: `@factql/factql/ai`

Needs `ai` (v5 or later) installed; it is an optional peer dependency, imported only by this subpath.

```js
import { generateText, stepCountIs } from "ai";
import { FactQL } from "@factql/factql";
import { factqlAiTool } from "@factql/factql/ai";

const factql = new FactQL({ apiKey: process.env.FACTQL_API_KEY });

const { text } = await generateText({
  model, // any model the AI SDK supports
  tools: { factql: factqlAiTool(factql, { workspaceId: "…" }) },
  stopWhen: stepCountIs(3),
  prompt: "Which 5 films earned the most rental revenue?",
});
```

## API

```ts
new FactQL({ apiKey, baseUrl = "https://api.factql.ai", endUserId? })

factql.ask(question, { workspaceId?, endUserId?, locale?, dryRun?, tenantId?, signal? }): Promise<AskResult>
factql.stream(question, { clientId, workspaceId?, sessionId?, newSession?, endUserId?, locale?, signal? }): AsyncGenerator<StreamEvent>
factql.whoami({ signal? }): Promise<Whoami>
```

- `endUserId` is sent as `X-End-User-Id`: a stable, opaque id for the person asking (1 to 128 letters, digits or `. _ : @ + -`).
- `locale` is `"en-GB"` or `"en-US"`, the English variant of the answer's wording. Rows are never localised.
- `dryRun` writes the query without running it.
- `tenantId` is sent as `X-Tenant-ID`, only for account-level keys that reach several tenants.
- `whoami()` tells you what a key is and where it points: `client_id` (needed by `stream()`), the bound workspace or the workspaces to choose from, and the plan.

Also exported: `FactQLError`, `AuthenticationError`, `SpendCapError`, `RateLimitError`, `UnavailableError`, `errorFor()`, `parseSSE()`, and the types.

## Links

- Docs: https://docs.factql.ai
- Get a key: https://factql.ai/?ref=npm

## License

MIT
