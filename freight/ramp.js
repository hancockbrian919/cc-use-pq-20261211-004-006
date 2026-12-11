import { code, text, object, conflict, requireFact, requireOpen, choice, gateCodes, gateTitles } from './terms.js';
import { declarationSummary } from './declarations.js';
import { requireCleared } from './checkpoint.js';

export const flightCatalog = Object.freeze([
  Object.freeze({ id: 'ZX-610', gate: '东侧 1', scope: 'east', allowance: 18000, controlledAllowance: 5000 }),
  Object.freeze({ id: 'ZX-612', gate: '东侧 2', scope: 'east', allowance: 12000, controlledAllowance: 0 }),
  Object.freeze({ id: 'ZX-615', gate: '南侧 1', scope: 'south', allowance: 25000, controlledAllowance: 10000 })
]);

export function flightUsage(parcels) {
  const total = { grams: 0, controlledGrams: 0, reserved: 0, handedOver: 0 };
  for (const parcel of parcels) {
    total.grams += parcel.allocation.grams;
    if (parcel.allocation.handling === 'controlled') total.controlledGrams += parcel.allocation.grams;
    if (parcel.stage === 'dispatched') total.handedOver += 1;
    else total.reserved += 1;
  }
  return total;
}

export function flightById(id) {
  const flight = flightCatalog.find(option => option.id === code(id, '航班'));
  requireFact(flight, 'UNKNOWN_FLIGHT', '前置货站未开放该航班');
  return flight;
}

// Seal-preserving reroute: measurements and qualifying conclusions carry over;
// evidence that cannot meet the new port standard becomes a pending recheck.
export function divert(parcel, input) {
  conflict(parcel.stage !== 'dispatched', 'PARCEL_LOCKED', '已交接货物不可改道', { stage: parcel.stage });
  object(input, '改道', ['gate', 'reason']);
  const gate = choice(input.gate, '目标口岸', gateCodes);
  const reason = text(input.reason, '改道依据');
  requireFact(gate !== parcel.targetGate, 'GATE_UNCHANGED', '目标口岸与当前口岸一致，无需改道');
  let next = { ...parcel, targetGate: gate, divertReason: reason };
  if (gate === 'south') {
    // Channel image reading does not satisfy the remote port's whole-box manual recheck.
    if (next.inspection && next.inspection.method !== 'manual') next = { ...next, inspection: null };
  } else {
    // Remote-port special confirmations belong only to the south gate standard.
    next = { ...next, remoteChecks: {} };
  }
  return next;
}

export function allocate(parcel, input, currentParcels) {
  requireOpen(parcel);
  object(input, '预留', ['flight']);
  const flight = flightById(input.flight);
  conflict(flight.scope === (parcel.targetGate ?? 'east'),
    'GATE_MISMATCH', '目标口岸补核未完成前不得预留不符航班',
    { targetGate: parcel.targetGate, flightGate: flight.scope });
  requireCleared(parcel);
  const allocated = flightUsage(currentParcels);
  const grams = parcel.scan.grams;
  const handling = declarationSummary(parcel).handling;

  conflict(allocated.grams + grams <= flight.allowance,
    'OVER_CAPACITY', '航班总额度不足', { available: flight.allowance - allocated.grams, required: grams });
  const restricted = handling === 'controlled' ? grams : 0;
  conflict(allocated.controlledGrams + restricted <= flight.controlledAllowance,
    'OVER_CONTROLLED_CAPACITY', '当前航班受限货额度不足',
    { available: flight.controlledAllowance - allocated.controlledGrams, required: restricted });

  return {
    ...parcel,
    stage: 'allocated',
    allocation: { flight: flight.id, grams, handling, revision: parcel.revision, seal: parcel.seal }
  };
}

export function release(parcel, input) {
  conflict(parcel.stage === 'allocated', 'NOT_RESERVED', '只有尚未交接的预留可以解除');
  object(input, '解除预留', ['reason']);
  return { ...parcel, stage: 'open', allocation: null, releaseReason: text(input.reason, '解除依据') };
}

// Reroute releases any reservation that no longer matches the parcel's target port,
// so stale loading pages cannot hand the box off under the old flight.
export function releaseForDivert(parcel, reason) {
  if (parcel.stage === 'allocated'
    && flightById(parcel.allocation.flight).scope !== (parcel.targetGate ?? 'east')) {
    return { ...parcel, stage: 'open', allocation: null, releaseReason: reason };
  }
  return parcel;
}

export function dispatch(parcel, input, actor, occurredAt) {
  conflict(parcel.stage === 'allocated', 'NOT_RESERVED', '须预留航班才可交接');
  requireCleared(parcel);
  object(input, '装载交接', ['seal', 'flight', 'receipt']);
  const seal = code(input.seal, '交接封签');
  const flight = flightById(input.flight);
  const receipt = code(input.receipt, '承运回执');
  conflict(seal === parcel.allocation.seal, 'SEAL_MISMATCH', '交接封签与装载预留不符');
  conflict(flight.id === parcel.allocation.flight, 'FLIGHT_MISMATCH', '交接航班与预留航班不符');
  conflict(flight.scope === (parcel.targetGate ?? 'east'), 'GATE_MISMATCH',
    '交接航班与目标口岸不符', { targetGate: parcel.targetGate, flightGate: flight.scope });
  return {
    ...parcel,
    stage: 'dispatched',
    dispatch: {
      receipt,
      occurredAt,
      actor,
      seal,
      flight: flight.id,
      revision: parcel.revision
    }
  };
}

export function frozenHandoff(parcel) {
  const { dispatch: signed, scan, items, decisions, inspection, allocation } = parcel;
  const gate = parcel.targetGate ?? 'east';
  const remoteLines = gate === 'south'
    ? items.filter(row => row.regime === 'rebate').map(row => ({
      id: row.id,
      checked: parcel.remoteChecks?.[row.id] ?? null
    }))
    : [];
  return {
    receipt: signed.receipt,
    parcelId: parcel.id,
    flight: signed.flight,
    gate,
    gateTitle: gateTitles[gate],
    seal: signed.seal,
    occurredAt: signed.occurredAt,
    signedBy: signed.actor,
    revision: signed.revision,
    grams: allocation.grams,
    handling: allocation.handling,
    lines: items.map(item => ({ ...item, checked: decisions[item.id] })),
    remoteLines,
    inspection,
    scan
  };
}
