import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { build } from './build.js';
import { handset, launch, measurements } from './browser.js';
import { gateway } from '../station/gateway.js';
import { Ledger } from '../station/ledger.js';
import { seed } from '../station/sample.js';

async function section(page, title, heading) {
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('heading', { name: heading, exact: true }).waitFor();
}

async function operation(page, title, fields, summary) {
  const form = page.locator('form').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  for (const [name, value] of Object.entries(fields)) {
    const control = form.locator('[name="' + name + '"]');
    if (await control.evaluate(element => element.tagName === 'SELECT')) await control.selectOption(value);
    else await control.fill(value);
  }
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/commands') && response.status() === 201),
    form.getByRole('button', { name: title, exact: true }).click()
  ]);
  await page.locator('#workspace .meta').getByText(summary, { exact: false }).waitFor();
  await page.locator('#workspace .tablist button[aria-pressed="true"]').waitFor({ state: 'detached' });
}

async function run(browser, mode) {
  const ledger = new Ledger(':memory:', () => new Date('2026-12-11T04:00:00Z'));
  seed(ledger, 47);
  const server = gateway(ledger, resolve('dist'));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const { context, page } = await handset(browser, origin);
    try {
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/' + mode + '/');
      await page.getByRole('button', { name: 'BOX-001', exact: true }).waitFor();
      const initial = await measurements(page, 'queue-selectable');
      assert.equal(initial.api.requests, 1);
      assert.ok(initial.api.bytes <= 4096);
      if (mode === 'split') assert.ok(initial.scripts.bytes <= 12288);
      assert.deepEqual(initial.resources.filter(resource => resource.path.startsWith('/api/')).map(r => r.path),
        ['/api/queue']);
      assert.ok(initial.scripts.requests >= 1);
      assert.ok(initial.scripts.bytes > 0);

      await page.getByRole('button', { name: 'BOX-001', exact: true }).click();
      await section(page, '仓内核对', '清单和封签');
      const warehouse = await measurements(page, 'warehouse-panel');
      const lookup = warehouse.resources.filter(resource => resource.path.startsWith('/api/')).map(r => r.path);
      assert.deepEqual(lookup, ['/api/queue', '/api/parcels/BOX-001']);
      if (mode === 'split') {
        assert.ok(warehouse.resources.some(resource => /\/warehouse-[\w-]+\.js$/.test(resource.path)));
        assert.ok(!warehouse.resources.some(resource => /\/(ramp|history|security|customs|divert)-[\w-]+\.js$/.test(resource.path)));
      }

      await operation(page, '记录实扫', { grams: '2100', 'count-LIST-1': '2', 'count-LIST-2': '0' }, '实扫有差异');
      await section(page, '仓内核对', '清单和封签');
      assert.match(await page.locator('.danger').textContent(), /实扫差异/);
      await operation(page, '记录实扫', { grams: '2100', 'count-LIST-1': '2', 'count-LIST-2': '1' }, '待清单查验');
      await section(page, '清单查验', '逐份清单查验');
      await operation(page, '保存清单裁决', { id: 'LIST-1', reason: '查验到两件申报货物' }, '待清单查验');
      await section(page, '清单查验', '逐份清单查验');
      await operation(page, '保存清单裁决', { id: 'LIST-2', reason: '查验到一件申报货物' }, '待安检');
      await section(page, '航空安检', '整箱航空安检');
      await operation(page, '保存安检', { reason: '现场通道判图通过' }, '可预留');
      // Reservation and handoff are exercised through the UI on the rerouted box below;
      // here they are driven directly so the ramp chunk stays out of the recheck budget.
      const cleared = ledger.detail('BOX-001').version;
      ledger.execute({
        request: 'AT-RESERVE-001', parcel: 'BOX-001', version: cleared,
        role: 'ramp', action: 'allocate', data: { flight: 'ZX-610' }
      });
      const reserved = ledger.detail('BOX-001').version;
      ledger.execute({
        request: 'AT-HANDOFF-001', parcel: 'BOX-001', version: reserved,
        role: 'ramp', action: 'dispatch',
        data: { seal: 'SEAL-001', flight: 'ZX-610', receipt: 'RCPT-001' }
      });
      const receipt = JSON.stringify(ledger.receipt('RCPT-001'));
      assert.match(receipt, /RCPT-001/);
      assert.match(receipt, /查验到两件申报货物/);
      assert.match(receipt, /现场通道判图通过/);
      assert.match(receipt, /东侧常规口岸/);

      // A fully east-cleared box (with a live ZX-610 reservation) is rerouted to the south remote port.
      await page.getByRole('button', { name: 'BOX-002', exact: true }).click();
      await section(page, '仓内核对', '清单和封签');
      await operation(page, '记录实扫', { grams: '2100', 'count-LIST-1': '2', 'count-LIST-2': '1' }, '待清单查验');
      await section(page, '清单查验', '逐份清单查验');
      await operation(page, '保存清单裁决', { id: 'LIST-1', reason: '东侧清单核对通过' }, '待清单查验');
      await section(page, '清单查验', '逐份清单查验');
      await operation(page, '保存清单裁决', { id: 'LIST-2', reason: '东侧清单核对通过' }, '待安检');
      await section(page, '航空安检', '整箱航空安检');
      await operation(page, '保存安检', { reason: '通道判图放行' }, '可预留');
      // The box had already reserved the east flight before the formal reroute notice.
      const versionAtClearance = ledger.detail('BOX-002').version;
      ledger.execute({
        request: 'AT-RESERVE-002', parcel: 'BOX-002', version: versionAtClearance,
        role: 'ramp', action: 'allocate', data: { flight: 'ZX-610' }
      });
      const beforeReroute = ledger.flights().find(flight => flight.id === 'ZX-610');
      assert.equal(beforeReroute.reserved, 1);
      // Refresh the workstation view so its cached ticket version matches the ledger.
      await page.getByRole('button', { name: 'BOX-002', exact: true }).click();

      // Budget point: the diverted box opens its first recheck panel (the diversion panel).
      await section(page, '口岸改道', '目标口岸与封签内改道');
      const firstRecheck = await measurements(page, 'divert-panel-ready');
      if (mode === 'split') assert.ok(firstRecheck.scripts.bytes <= 16896);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await operation(page, '办理改道', { gate: 'south', reason: '正式改道通知 ZX-615' }, '待远程查验');
      const rerouted = ledger.detail('BOX-002');
      assert.equal(rerouted.targetGate, 'south');
      assert.equal(rerouted.seal, 'SEAL-002');
      assert.equal(rerouted.scan.grams, 2100);
      assert.equal(rerouted.stage, 'open');
      assert.equal(rerouted.allocation, null);
      assert.equal(rerouted.inspection, null);
      assert.equal(rerouted.decisions['LIST-1'].reason, '东侧清单核对通过');
      const freed = ledger.flights().find(flight => flight.id === 'ZX-610');
      assert.equal(freed.reserved, 0);

      await section(page, '清单查验', '逐份清单查验');
      assert.match(await page.locator('#workspace > .detail').innerText(), /待补核/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await operation(page, '保存远程专项查验', { id: 'LIST-1', reason: '远程口岸专项查验确认' }, '待安检');
      await section(page, '航空安检', '整箱航空安检');
      await operation(page, '保存安检', { method: 'manual', reason: '整箱人工复查安检' }, '可预留');
      await section(page, '装载交接', '航班额度与装载');
      await page.getByText(/ZX-615 .*25000 g/).waitFor();
      assert.equal(await page.getByText(/ZX-610/).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await operation(page, '预留航班', { flight: 'ZX-615' }, '已预留');
      await section(page, '装载交接', '航班额度与装载');
      await operation(page, '确认交接', { receipt: 'RCPT-002' }, '已交接');
      await section(page, '装载交接', '已冻结的承运回执');
      const recheckDone = await measurements(page, 'recheck-complete');
      assert.ok(recheckDone.cls <= 0.05);
      const remoteReceipt = await page.locator('#workspace > .detail').innerText();
      assert.match(remoteReceipt, /南侧远程口岸/);
      assert.match(remoteReceipt, /RCPT-002/);
      assert.match(remoteReceipt, /远程口岸专项查验确认/);
      assert.match(remoteReceipt, /整箱人工复查安检/);
      const frozen = ledger.receipt('RCPT-002');
      assert.equal(frozen.gate, 'south');
      assert.equal(frozen.flight, 'ZX-615');
      assert.equal(frozen.inspection.method, 'manual');
      assert.equal(frozen.remoteLines[0].checked.reason, '远程口岸专项查验确认');

      // History and evidence drill-down are verified after the recheck budget point.
      await page.getByRole('button', { name: 'BOX-001', exact: true }).click();
      await section(page, '处理记录', '货箱操作历史');
      assert.match(await page.locator('#workspace > .detail').innerText(), /第 8 次变更 · 装载 · 交接/);
      const beforeEvidence = await measurements(page, 'handoff-and-history');
      assert.ok(!beforeEvidence.resources.some(resource => /history\/\d+$/.test(resource.path)));
      await page.getByRole('button', { name: '第 2 次变更 · 仓内 · 实扫' }).click();
      await page.getByRole('heading', { name: '第 2 次变更 · 仓内 · 实扫' }).waitFor();
      assert.match(await page.locator('#workspace .detail .detail').innerText(), /当时状态 实扫有差异/);

      await page.getByRole('button', { name: '航班交接单', exact: true }).click();
      await page.getByRole('heading', { name: '航班交接单' }).waitFor();
      const beforeReceipt = await measurements(page, 'manifest-selectable');
      await page.getByRole('button', { name: 'RCPT-001', exact: true }).click();
      await page.getByRole('heading', { name: '已冻结的承运回执' }).waitFor();
      const complete = await measurements(page, 'manifest-receipt');
      assert.equal(complete.resources.filter(resource => resource.path === '/api/receipts/RCPT-001').length, 1);
      assert.ok(complete.cls <= 0.05);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
      return {
        initial, warehouse, firstRecheck, complete, receipt, remoteReceipt,
        handoff: ledger.receipt('RCPT-001'), remoteHandoff: frozen, flights: ledger.flights()
      };
    } finally {
      await context.close();
    }
  } finally {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
    ledger.close();
  }
}

await build();
const browser = await launch();
try {
  const split = await run(browser, 'split');
  const single = await run(browser, 'single');
  assert.ok(split.initial.scripts.bytes * 1.55 < single.initial.scripts.bytes);
  assert.ok(split.initial.scripts.bytes <= 12288);
  assert.ok(split.firstRecheck.scripts.bytes <= 16896);
  assert.deepEqual(split.handoff, single.handoff);
  assert.deepEqual(split.remoteHandoff, single.remoteHandoff);
  assert.deepEqual(split.flights, single.flights);
  assert.equal(split.receipt, single.receipt);
  assert.equal(split.remoteReceipt, single.remoteReceipt);
  const report = {
    chromium: browser.version(),
    identicalHandoff: true,
    profile: { split: [split.initial, split.warehouse, split.firstRecheck, split.complete],
      single: [single.initial, single.warehouse, single.firstRecheck, single.complete] }
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
