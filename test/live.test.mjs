// One live call against the public sample data. Skipped unless FACTQL_LIVE=1.
// The sample key and ids are fetched at run time; nothing is committed.
// The sample allows a couple of questions a minute per IP: this asks one
// suggested (cached) question once and never retries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FactQL, RateLimitError } from "@factql/factql";

const BASE = process.env.FACTQL_BASE_URL || "https://api.factql.ai";

test("live: ask one suggested question on the sample data", { skip: process.env.FACTQL_LIVE !== "1" }, async (t) => {
  const res = await fetch(`${BASE}/sample`);
  if (res.status === 429) return t.skip("sample rate limit reached; not retrying");
  assert.equal(res.status, 200, `GET /sample returned ${res.status}`);
  const sample = await res.json();

  const fq = new FactQL({ apiKey: sample.api_key, baseUrl: BASE, endUserId: "factql-js-smoke" });
  let r;
  try {
    r = await fq.ask(sample.suggested_questions[0], {
      workspaceId: sample.workspace_id ?? undefined,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    if (e instanceof RateLimitError) return t.skip(`rate limited (retry after ${e.retryAfter}s); not retrying`);
    throw e;
  }
  t.diagnostic(`result=${r.result} declined=${r.declined} rows=${r.data?.rows?.length} trace_id=${r.trace_id}`);
  assert.equal(typeof r.declined, "boolean");
  if (r.declined) {
    assert.ok(r.explanation || r.error, "a decline carries a reason");
  } else {
    assert.equal(typeof r.sql, "string");
    assert.ok(Array.isArray(r.data?.columns) && Array.isArray(r.data?.rows));
  }
});
