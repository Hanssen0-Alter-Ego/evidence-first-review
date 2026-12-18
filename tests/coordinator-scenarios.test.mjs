import test from 'node:test';
import assert from 'node:assert/strict';

// Synthetic fixtures for the protocol, not an implementation of a scheduler.
const blank = (head) => ({head, lanes: {}, publication: 'none'});
const upsert = (jobs, head) => jobs.get(head) ?? jobs.set(head, blank(head)).get(head);
function reconcile(job, live, o) {
  if (job.head !== live) return 'supersede';
  if (o.kind === 'mail_missing') return 'verify_canonical_and_claim';
  if (o.kind === 'publish') {
    if (o.exactReceipt) return 'record_published';
    return job.publication === 'unknown' ? 'lookup_write' : 'publish_if_authorized';
  }
  const lane = job.lanes[o.lane];
  if (lane === 'success') return 'keep_result';
  if (o.exactReceipt) return 'record_result';
  if (lane === 'ack_unknown' || o.kind === 'callback_missing') return 'lookup_attempt';
  if (lane === 'healthy' || lane === 'queued') return 'check_later';
  if (o.kind === 'access_denied') return 'block_and_notify';
  if (o.kind === 'transient' && o.retryBudget > 0) return 'retry_failed_lane';
  if (o.kind === 'transient') return 'block_and_notify';
  return 'no_action';
}
test('missing mail discovered by canonical read, duplicate shares a claim', () => {
  const jobs = new Map();
  const j = upsert(jobs, 'new');
  assert.equal(reconcile(j, 'new', {kind:'mail_missing'}), 'verify_canonical_and_claim');
  assert.equal(upsert(jobs, 'new'), j);
  assert.notEqual(upsert(jobs, 'other'), j);
});
test('lost start acknowledgement probes existing operation, not redispatch', () => {
  const j = blank('a'); j.lanes.one = 'ack_unknown';
  assert.equal(reconcile(j, 'a', {lane:'one', kind:'transient', retryBudget:2}), 'lookup_attempt');
});
test('lost completion callback recovers original receipt', () => {
  const j = blank('a');
  assert.equal(reconcile(j, 'a', {lane:'one', kind:'callback_missing'}), 'lookup_attempt');
  assert.equal(reconcile(j, 'a', {lane:'one', kind:'callback_missing', exactReceipt:true}), 'record_result');
});
test('lost publish receipt must not cause second write', () => {
  const j = blank('a'); j.publication = 'unknown';
  assert.equal(reconcile(j, 'a', {kind:'publish'}), 'lookup_write');
  assert.equal(reconcile(j, 'a', {kind:'publish', exactlyAbsent:true}), 'lookup_write');
  assert.equal(reconcile(j, 'a', {kind:'publish', exactReceipt:true}), 'record_published');
});
test('old output cannot publish for new head', () => {
  assert.equal(reconcile(blank('old'), 'new', {kind:'publish', exactReceipt:true}), 'supersede');
});
test('slow healthy and queued remain live', () => {
  for (const phase of ['healthy', 'queued']) {
    const j = blank('a'); j.lanes.one = phase;
    assert.equal(reconcile(j, 'a', {lane:'one', kind:'timer'}), 'check_later');
  }
});
test('retry only the failed lane; no retry for refusal or exhausted budget', () => {
  const j = blank('a'); j.lanes.one = 'success';
  assert.equal(reconcile(j, 'a', {lane:'one', kind:'transient', retryBudget:1}), 'keep_result');
  assert.equal(reconcile(j, 'a', {lane:'two', kind:'transient', retryBudget:1}), 'retry_failed_lane');
  assert.equal(reconcile(j, 'a', {lane:'two', kind:'transient', retryBudget:0}), 'block_and_notify');
  assert.equal(reconcile(j, 'a', {lane:'two', kind:'access_denied', retryBudget:1}), 'block_and_notify');
});
