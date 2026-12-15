import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.mjs";

let server;
let base;

before(async () => {
  server = createApp();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

async function triage(body, { raw = false } = {}) {
  const reply = await fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ? body : JSON.stringify(body),
  });
  return { status: reply.status, body: await reply.json() };
}

const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

test("ready: topic and draft are returned", async () => {
  const { status, body } = await triage({ text: "Какая цена за единицу?" });
  assert.equal(status, 200);
  assert.equal(body.status, "ready");
  assert.equal(body.topic, "pricing");
  assert.equal(typeof body.draft, "string");
  assert.notEqual(body.draft.trim(), "");
});

test("ready: delivery and other topics", async () => {
  assert.equal((await triage({ text: "Когда будет доставка?" })).body.topic, "delivery");
  assert.equal((await triage({ text: "Здравствуйте" })).body.topic, "other");
});

// Failure behaviour: every model failure becomes manual_review with HTTP 200.
for (const marker of ["[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`manual_review on ${marker}`, async () => {
    const { status, body } = await triage({ text: `Вопрос ${marker}` });
    assert.equal(status, 200);
    assert.deepEqual(body, MANUAL_REVIEW);
  });
}

test("timeout is cut off at ~300 ms, not the mock's 1200 ms", async () => {
  const started = performance.now();
  await triage({ text: "[timeout]" });
  assert.ok(performance.now() - started < 900);
});

test("manual_review even if the provider ignores the abort signal", async () => {
  const slow = createApp({
    timeoutMs: 50,
    classify: () => new Promise((resolve) => setTimeout(() => resolve('{"topic":"other","draft":"x"}'), 500)),
  });
  await new Promise((resolve) => slow.listen(0, "127.0.0.1", resolve));
  try {
    const reply = await fetch(`http://127.0.0.1:${slow.address().port}/api/triage`, {
      method: "POST",
      body: JSON.stringify({ text: "привет" }),
    });
    assert.deepEqual(await reply.json(), MANUAL_REVIEW);
  } finally {
    await new Promise((resolve) => slow.close(resolve));
  }
});

test("manual_review when the model returns a non-object", async () => {
  const odd = createApp({ classify: async () => "null" });
  await new Promise((resolve) => odd.listen(0, "127.0.0.1", resolve));
  try {
    const reply = await fetch(`http://127.0.0.1:${odd.address().port}/api/triage`, {
      method: "POST",
      body: JSON.stringify({ text: "привет" }),
    });
    assert.deepEqual(await reply.json(), MANUAL_REVIEW);
  } finally {
    await new Promise((resolve) => odd.close(resolve));
  }
});

const INVALID = [
  ["empty string", { text: "" }],
  ["whitespace only", { text: "   \n " }],
  ["missing text", {}],
  ["number", { text: 42 }],
  ["null", { text: null }],
  ["array body", ["text"]],
  ["null body", null],
];
for (const [name, payload] of INVALID) {
  test(`invalid_input: ${name}`, async () => {
    const { status, body } = await triage(payload);
    assert.equal(status, 400);
    assert.deepEqual(body, { status: "invalid_input" });
  });
}

test("invalid_input: broken JSON", async () => {
  const { status, body } = await triage("{not json", { raw: true });
  assert.equal(status, 400);
  assert.deepEqual(body, { status: "invalid_input" });
});
