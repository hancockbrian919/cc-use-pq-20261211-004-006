import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoData } from '../station/sample.js';
import { fixture, refuses } from './workflow.js';

test('registration defaults to the east gate and may explicitly target the remote gate', context => {
  const { box, ledger } = fixture();
  context.after(() => ledger.close());
  box('BOX-EAST');
  assert.equal(ledger.detail('BOX-EAST').targetGate, 'east');
  box('BOX-SOUTH', { ...demoData(), gate: 'south' });
  assert.equal(ledger.detail('BOX-SOUTH').targetGate, 'south');
  refuses(() => box('BOX-BAD', { ...demoData(), gate: 'north' }), 'INVALID_CHOICE');
});

test('seal-preserving divert to south keeps scan and standard checks, pending only remote items', context => {
  const { prepare, divert, ledger } = fixture();
  context.after(() => ledger.close());
  prepare('BOX-REROUTE');
  const before = ledger.detail('BOX-REROUTE');
  assert.equal(before.readiness.ready, true);
  const result = divert('BOX-REROUTE', 'south');
  assert.equal(result.parcel.waiting, 'remote');
  const after = ledger.detail('BOX-REROUTE');
  assert.equal(after.targetGate, 'south');
  assert.equal(after.seal, before.seal);
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.scan, before.scan);
  assert.equal(after.decisions['LIST-1'].outcome, 'pass');
  assert.equal(after.decisions['LIST-2'].outcome, 'pass');
  assert.equal(after.readiness.waiting, 'remote');
  assert.equal(after.readiness.pendingRemote, 1);
  // The xray whole-box clearance does not meet the remote manual standard.
  assert.equal(after.inspection, null);
  assert.equal(ledger.history('BOX-REROUTE').events[0].action, 'divert');
});

test('a prior manual recheck stays valid after reroute and only rebate lines need remote confirmation', context => {
  const { box, scan, decide, inspect, divert, ledger } = fixture();
  context.after(() => ledger.close());
  const data = demoData();
  data.items[0].regime = 'standard';
  data.items[1].regime = 'standard';
  box('BOX-MANUAL', data);
  scan('BOX-MANUAL');
  decide('BOX-MANUAL', 'LIST-1');
  decide('BOX-MANUAL', 'LIST-2');
  inspect('BOX-MANUAL', 'manual');
  divert('BOX-MANUAL', 'south');
  const parcel = ledger.detail('BOX-MANUAL');
  assert.equal(parcel.readiness.waiting, 'ramp');
  assert.equal(parcel.readiness.ready, true);
  assert.equal(parcel.inspection.method, 'manual');
});

test('remote special checks are limited to rebate lines under the south target', context => {
  const { prepare, divert, remote, ledger } = fixture();
  context.after(() => ledger.close());
  prepare('BOX-REMOTE');
  refuses(() => remote('BOX-REMOTE', 'LIST-1'), 'REMOTE_GATE_REQUIRED');
  divert('BOX-REMOTE', 'south');
  refuses(() => remote('BOX-REMOTE', 'LIST-2'), 'REMOTE_LINE_REQUIRED');
  remote('BOX-REMOTE', 'LIST-1', 'hold');
  assert.equal(ledger.detail('BOX-REMOTE').readiness.waiting, 'remote');
  remote('BOX-REMOTE', 'LIST-1');
  assert.equal(ledger.detail('BOX-REMOTE').readiness.waiting, 'security');
});

test('ramp cannot reserve mismatched flights until every target-gate recheck passes', context => {
  const { prepare, divert, remote, inspect, reserve, ledger, submit } = fixture();
  context.after(() => ledger.close());
  prepare('BOX-GATE');
  divert('BOX-GATE', 'south');
  refuses(() => reserve('BOX-GATE', 'ZX-610'), 'GATE_MISMATCH');
  refuses(() => reserve('BOX-GATE', 'ZX-615'), 'NOT_CLEARED');
  remote('BOX-GATE', 'LIST-1');
  refuses(() => reserve('BOX-GATE', 'ZX-615'), 'NOT_CLEARED', { waiting: 'security' });
  refuses(() => reserve('BOX-GATE', 'ZX-610'), 'GATE_MISMATCH');
  // The xray pass cannot satisfy the remote port; it must be replaced by manual evidence.
  refuses(() => inspect('BOX-GATE', 'xray'), 'MANUAL_REQUIRED');
  assert.equal(ledger.detail('BOX-GATE').inspection, null);
  assert.equal(ledger.detail('BOX-GATE').readiness.waiting, 'security');
  inspect('BOX-GATE', 'manual');
  refuses(() => reserve('BOX-GATE', 'ZX-610'), 'GATE_MISMATCH');
  reserve('BOX-GATE', 'ZX-615');
  const flight = ledger.flights().find(row => row.id === 'ZX-615');
  assert.equal(flight.reserved, 1);
  assert.equal(flight.grams, 2100);
});

test('rerouting a reserved box releases the old flight quota before any new allocation', context => {
  const { prepare, reserve, divert, remote, inspect, ledger, submit } = fixture();
  context.after(() => ledger.close());
  prepare('BOX-SWITCH');
  reserve('BOX-SWITCH', 'ZX-610');
  assert.equal(ledger.flights().find(row => row.id === 'ZX-610').reserved, 1);
  const result = divert('BOX-SWITCH', 'south');
  assert.equal(result.parcel.stage, 'open');
  assert.equal(result.parcel.allocation, null);
  assert.equal(ledger.flights().find(row => row.id === 'ZX-610').reserved, 0);
  const stale = ledger.detail('BOX-SWITCH');
  assert.equal(stageOf(stale), 'open');
  remote('BOX-SWITCH', 'LIST-1');
  submit('BOX-SWITCH', 'inspect', { method: 'manual', outcome: 'pass', reason: '整箱人工复查' });
  submit('BOX-SWITCH', 'allocate', { flight: 'ZX-615' });
  const south = ledger.flights().find(row => row.id === 'ZX-615');
  assert.equal(south.reserved, 1);
  assert.equal(south.grams, 2100);
});

function stageOf(parcel) {
  return parcel.stage;
}

test('dispatch freezes the target gate with both declaration and remote inspection evidence', context => {
  const { prepare, reserve, divert, remote, inspect, handOver, submit, ledger } = fixture();
  context.after(() => ledger.close());
  prepare('BOX-FINAL');
  reserve('BOX-FINAL', 'ZX-610');
  divert('BOX-FINAL', 'south');
  remote('BOX-FINAL', 'LIST-1');
  inspect('BOX-FINAL', 'manual');
  submit('BOX-FINAL', 'allocate', { flight: 'ZX-615' });
  refuses(() => handOver('BOX-FINAL', 'RCPT-SOUTH', 'ZX-610'), 'FLIGHT_MISMATCH');
  handOver('BOX-FINAL', 'RCPT-SOUTH', 'ZX-615');
  const receipt = ledger.receipt('RCPT-SOUTH');
  assert.equal(receipt.gate, 'south');
  assert.equal(receipt.gateTitle, '南侧远程口岸');
  assert.equal(receipt.flight, 'ZX-615');
  assert.deepEqual(receipt.remoteLines.map(line => line.id), ['LIST-1']);
  assert.equal(receipt.remoteLines[0].checked.outcome, 'pass');
  assert.equal(receipt.inspection.method, 'manual');
  refuses(() => divert('BOX-FINAL', 'east'), 'PARCEL_LOCKED');
});

test('a seal correction or new physical scan resets every gate conclusion but keeps the target', context => {
  const { prepare, reserve, divert, remote, inspect, scan, ledger, submit } = fixture();
  context.after(() => ledger.close());
  prepare('BOX-RESET');
  reserve('BOX-RESET', 'ZX-610');
  divert('BOX-RESET', 'south');
  remote('BOX-RESET', 'LIST-1');
  inspect('BOX-RESET', 'manual');
  scan('BOX-RESET', 2102);
  const rescanned = ledger.detail('BOX-RESET');
  assert.equal(rescanned.targetGate, 'south');
  assert.deepEqual(rescanned.decisions, {});
  assert.equal(rescanned.inspection, null);
  assert.deepEqual(rescanned.remoteChecks, {});
  assert.equal(rescanned.readiness.waiting, 'customs');
  // Rebuild the south-gate evidence chain after the fresh observation.
  const parcel = ledger.detail('BOX-RESET');
  for (const item of parcel.items) {
    submit('BOX-RESET', 'decide', { id: item.id, outcome: 'pass', reason: '重扫后复核 ' + item.id });
  }
  submit('BOX-RESET', 'remoteCheck', {
    id: 'LIST-1', outcome: 'pass', reason: '重扫后远程专项确认'
  });
  submit('BOX-RESET', 'inspect', { method: 'manual', outcome: 'pass', reason: '重扫后人工复查' });
  assert.equal(ledger.detail('BOX-RESET').readiness.ready, true);

  const proposal = demoData();
  proposal.seal = 'SEAL-NEW';
  submit('BOX-RESET', 'revise', { ...proposal, reason: '申报更正换新封签' });
  const revised = ledger.detail('BOX-RESET');
  assert.equal(revised.targetGate, 'south');
  assert.deepEqual(revised.remoteChecks, {});
  assert.equal(revised.readiness.waiting, 'scan');
});

test('rerouting back to the conventional gate re-enables xray evidence and preserves history', context => {
  const { prepare, divert, inspect, reserve, remote, ledger, submit } = fixture();
  context.after(() => ledger.close());
  prepare('BOX-BACK');
  divert('BOX-BACK', 'south');
  remote('BOX-BACK', 'LIST-1');
  refuses(() => divert('BOX-BACK', 'south'), 'GATE_UNCHANGED');
  submit('BOX-BACK', 'inspect', { method: 'manual', outcome: 'pass', reason: '人工复查' });
  divert('BOX-BACK', 'east');
  const parcel = ledger.detail('BOX-BACK');
  assert.equal(parcel.inspection.method, 'manual');
  assert.equal(parcel.readiness.ready, true);
  assert.deepEqual(parcel.remoteChecks, {});
  reserve('BOX-BACK', 'ZX-610');
  assert.equal(ledger.flights().find(row => row.id === 'ZX-610').reserved, 1);
  assert.deepEqual(
    ledger.history('BOX-BACK').events.map(event => event.action),
    ['allocate', 'divert', 'inspect', 'remoteCheck', 'divert', 'inspect', 'decide', 'decide', 'scan', 'register']
  );
});

test('a box explicitly registered for the south gate must complete remote evidence from the start', context => {
  const { box, scan, decide, inspect, reserve, remote, ledger } = fixture();
  context.after(() => ledger.close());
  box('BOX-REMOTE-START', { ...demoData(), gate: 'south' });
  scan('BOX-REMOTE-START');
  decide('BOX-REMOTE-START', 'LIST-1');
  decide('BOX-REMOTE-START', 'LIST-2');
  refuses(() => reserve('BOX-REMOTE-START', 'ZX-615'), 'NOT_CLEARED', { waiting: 'remote' });
  remote('BOX-REMOTE-START', 'LIST-1');
  refuses(() => reserve('BOX-REMOTE-START', 'ZX-615'), 'NOT_CLEARED', { waiting: 'security' });
  refuses(() => inspect('BOX-REMOTE-START', 'xray'), 'MANUAL_REQUIRED');
  inspect('BOX-REMOTE-START', 'manual');
  reserve('BOX-REMOTE-START', 'ZX-615');
  const summary = ledger.page({ waiting: 'allocated' }).records.find(row => row.id === 'BOX-REMOTE-START');
  assert.equal(summary.gate, 'south');
});
