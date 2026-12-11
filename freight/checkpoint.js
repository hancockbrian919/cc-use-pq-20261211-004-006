import { code, choice, conflict, object, text, requireFact, requireOpen } from './terms.js';
import { declarationSummary } from './declarations.js';

const outcomes = ['pass', 'hold'];

function scanned(parcel) {
  requireOpen(parcel);
  conflict(parcel.scan && parcel.scan.discrepancies.length === 0,
    'SCAN_REQUIRED', '须有无差异的当前实扫记录');
}

function evidence(parcel, actor, outcome, reason) {
  return {
    actor,
    outcome,
    reason,
    revision: parcel.revision,
    scan: parcel.scan.generation
  };
}

export function decideDeclaration(parcel, input, actor) {
  scanned(parcel);
  object(input, '清单裁决', ['id', 'outcome', 'reason']);
  const id = code(input.id, '裁决清单号');
  requireFact(parcel.items.some(row => row.id === id), 'UNKNOWN_DECLARATION', '裁决清单不属于本箱');
  const outcome = choice(input.outcome, '清单裁决', outcomes);
  const reason = text(input.reason, '查验依据');
  return {
    ...parcel,
    decisions: { ...parcel.decisions, [id]: evidence(parcel, actor, outcome, reason) }
  };
}

// Remote-port special inspection is required per rebate line while targeting the south gate.
export function remoteCheck(parcel, input, actor) {
  scanned(parcel);
  requireFact(parcel.targetGate === 'south', 'REMOTE_GATE_REQUIRED',
    '远程口岸专项查验仅适用于南侧远程口岸目标箱');
  object(input, '远程专项查验', ['id', 'outcome', 'reason']);
  const id = code(input.id, '专项查验清单号');
  const line = parcel.items.find(row => row.id === id);
  requireFact(line, 'UNKNOWN_DECLARATION', '查验清单不属于本箱');
  requireFact(line.regime === 'rebate', 'REMOTE_LINE_REQUIRED',
    '远程口岸专项查验仅针对退税申报清单');
  const outcome = choice(input.outcome, '专项查验结论', outcomes);
  const reason = text(input.reason, '专项查验依据');
  return {
    ...parcel,
    remoteChecks: { ...parcel.remoteChecks, [id]: evidence(parcel, actor, outcome, reason) }
  };
}

export function inspectParcel(parcel, input, actor) {
  scanned(parcel);
  object(input, '安检', ['method', 'outcome', 'reason']);
  const method = choice(input.method, '安检方式', ['xray', 'manual']);
  const outcome = choice(input.outcome, '安检结论', outcomes);
  const reason = text(input.reason, '安检依据');
  if (outcome === 'pass' && declarationSummary(parcel).handling === 'controlled') {
    requireFact(method === 'manual', 'MANUAL_REQUIRED', '受限货须人工复查才能通过');
  }
  if (outcome === 'pass' && parcel.targetGate === 'south') {
    requireFact(method === 'manual', 'MANUAL_REQUIRED', '南侧远程口岸整箱须人工复查安检');
  }
  return { ...parcel, inspection: { ...evidence(parcel, actor, outcome, reason), method } };
}

function gateOf(parcel) {
  return parcel.targetGate ?? 'east';
}

export function remotePending(parcel) {
  if (gateOf(parcel) !== 'south') return [];
  return parcel.items
    .filter(row => row.regime === 'rebate' && parcel.remoteChecks?.[row.id]?.outcome !== 'pass')
    .map(row => row.id);
}

export function readiness(parcel) {
  const gate = gateOf(parcel);
  if (!parcel.scan) {
    return { ready: false, waiting: 'scan', pendingLines: parcel.items.length, pendingRemote: 0, gate };
  }
  if (parcel.scan.discrepancies.length) {
    return { ready: false, waiting: 'discrepancy', pendingLines: parcel.items.length, pendingRemote: 0, gate };
  }
  const pendingLines = parcel.items.filter(row => parcel.decisions[row.id]?.outcome !== 'pass').length;
  if (pendingLines) return { ready: false, waiting: 'customs', pendingLines, pendingRemote: 0, gate };
  const pendingRemote = remotePending(parcel);
  if (pendingRemote.length) {
    return { ready: false, waiting: 'remote', pendingLines, pendingRemote: pendingRemote.length, gate };
  }
  if (parcel.inspection?.outcome !== 'pass'
    || (gate === 'south' && parcel.inspection.method !== 'manual')) {
    return { ready: false, waiting: 'security', pendingLines, pendingRemote: 0, gate };
  }
  return { ready: true, waiting: 'ramp', pendingLines, pendingRemote: 0, gate };
}

export function requireCleared(parcel) {
  const state = readiness(parcel);
  conflict(state.ready, 'NOT_CLEARED', '货箱的清单、专项查验及安检均须通过', state);
}
