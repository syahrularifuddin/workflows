import assert from 'node:assert/strict';
import test from 'node:test';

import { commentableLines, main, readStream, splitFindings, validateReview } from './llm-review.mjs';

test('accepts structured approval and actionable rejection', () => {
  assert.equal(validateReview({ decision: 'approve', summary: 'No defects found', findings: [] }, []).decision, 'approve');
  assert.equal(validateReview({ decision: 'request_changes', summary: 'Bug', findings: [{ path: 'a.js', severity: 'high', description: 'Null dereference' }] }, ['a.js']).findings.length, 1);
});
test('fails closed on malformed or contradictory reviews', () => {
  for (const value of [null, {}, { decision: 'approve', summary: 'ok', findings: [{ path: 'a.js', severity: 'high', description: 'bug' }] }, { decision: 'request_changes', summary: 'bug', findings: [] }]) {
    assert.throws(() => validateReview(value, ['a.js']));
  }
});

test('status gate uses separate credentials and fails closed on invalid CI or status errors', async() => {
  const saved = { ...process.env };
  const originalFetch = globalThis.fetch;
  const sha = 'a'.repeat(40);
  Object.assign(process.env, { GH_TOKEN: 'app', STATUS_TOKEN: 'status', LLM_API_KEY: 'key', REPOSITORY: 'owner/repo', PR_NUMBER: '9', EXPECTED_SHA: sha });
  delete process.env.WORKFLOW_RUN_ID;
  try {
    for (const brokenStatus of [false, true]) {
      const writes = [];
      globalThis.fetch = async(url, options) => {
        if (url.includes('/statuses/')) {
          assert.ok(url.endsWith(sha));
          assert.equal(options.headers.Authorization, 'Bearer status');
          writes.push(JSON.parse(options.body));
          return { ok: !brokenStatus, status: 403, json: async() => ({}) };
        }
        assert.equal(options.headers.Authorization, 'Bearer app');
        if (url.includes('/runs?')) assert.ok(url.includes('/workflows/ci.yml/'));
        return { ok: true, json: async() => url.includes('/runs?')
          ? { workflow_runs: [{ id: 1, head_sha: sha, status: 'completed', conclusion: 'failure', pull_requests: [{ number: 9 }] }] }
          : { state: 'open', draft: false, head: { sha }, base: { repo: { full_name: 'owner/repo' } } } };
      };
      await assert.rejects(main(), brokenStatus ? /GitHub API failed/ : /lacks successful CI/);
      assert.deepEqual(writes.map(s => s.state), ['pending', 'failure']);
      assert.ok(writes.every(s => s.context === 'AI Review'));
    }
  } finally {
    globalThis.fetch = originalFetch;
    process.env = saved;
  }
});

test('reads a streamed completion split across arbitrary chunk boundaries', async() => {
  const events = [': keep-alive', '', 'data: {"choices":[{"index":0,"delta":{"content":"{\\"a\\":"}}]}', '',
    'data: {"choices":[{"index":0,"delta":{"content":"1}"},"finish_reason":"stop"}]}', '', 'data: [DONE]', ''].join('\n');
  const bytes = new TextEncoder().encode(events);
  const chunks = [bytes.slice(0, 7), bytes.slice(7, 60), bytes.slice(60)];
  const result = await readStream((async function* () { yield* chunks; })());
  assert.deepEqual(result, { content: '{"a":1}', finish: 'stop', reasoning: 0 });
  const truncated = await readStream([new TextEncoder().encode('data: {"choices":[{"index":0,"delta":{"content":"{"},"finish_reason":"length"}]}')]);
  assert.equal(truncated.finish, 'length');
  const thought = await readStream([new TextEncoder().encode('data: {"choices":[{"index":0,"delta":{"reasoning_content":"hmm"}}]}\ndata: {"choices":[{"index":0,"delta":{"content":"{}"},"finish_reason":"stop"}]}\n')]);
  assert.deepEqual(thought, { content: '{}', finish: 'stop', reasoning: 3 });
  await assert.rejects(readStream([new TextEncoder().encode('data: {"choices":[{"index":1,"delta":{}}]}\n')]));
  await assert.rejects(readStream([new TextEncoder().encode('data: not json\n')]));
  await assert.rejects(readStream([new TextEncoder().encode('x'.repeat(200_001))]), /too long/);
  const many = 'data: {"choices":[{"index":0,"delta":{"content":"a"}}]}\n\n'.repeat(5000) + 'data:\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n';
  assert.deepEqual(await readStream([new TextEncoder().encode(many)]), { content: 'a'.repeat(5000), finish: 'stop', reasoning: 0 });
});

test('anchors findings on diff lines as inline comments and keeps the rest in the body', () => {
  const patch = '@@ -1,3 +1,4 @@\n keep\n-old\n+new\n+added\n ctx\n@@ -20,2 +21,2 @@\n x\n+y';
  assert.deepEqual([...commentableLines(patch)], [1, 2, 3, 4, 21, 22]);
  const files = [{ filename: 'a.js', patch }];
  const { comments, general } = splitFindings([
    { path: 'a.js', line: 3, severity: 'high', description: 'bug' },
    { path: 'a.js', line: 10, severity: 'low', description: 'outside diff' },
    { path: 'a.js', severity: 'medium', description: 'file-level' }
  ], files);
  assert.deepEqual(comments, [{ path: 'a.js', line: 3, side: 'RIGHT', body: '**high**: bug' }]);
  assert.equal(general.length, 2);
  const loose = validateReview({ decision: 'request_changes', summary: 's', findings: [
    { path: 'a.js', line: '3', severity: 'high', description: 'd' },
    { path: 'elsewhere.js`@x', line: 4, severity: 'low', description: 'd' }] }, ['a.js']);
  assert.deepEqual(loose.findings.map(f => [f.path, f.line]), [['a.js', null], ['(outside diff)', 4]]);
  assert.equal(loose.decision, 'request_changes');
});
