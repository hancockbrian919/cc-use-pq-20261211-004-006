import { actionForm, facts, node, resultChoices, reason } from '../components.js';

export function render(parcel, context) {
  const panel = node('div');
  const gate = parcel.targetGate ?? 'east';
  panel.append(node('h3', '逐份清单查验'), facts(parcel.items.map(item => {
    const decision = parcel.decisions[item.id];
    const result = decision ? (decision.outcome === 'pass' ? '通过' : '待复查') + ' · ' + decision.reason : '未裁决';
    return item.id + ' · ' + item.label + ' · ' + result;
  })));
  if (gate === 'south') {
    const rebate = parcel.items.filter(item => item.regime === 'rebate');
    panel.append(node('h3', '远程口岸专项查验'),
      node('p', '南侧远程口岸要求每份退税清单附专项查验确认。', 'note'),
      facts(rebate.map(item => {
        const check = parcel.remoteChecks?.[item.id];
        return item.id + ' · 退税申报 · '
          + (check ? ((check.outcome === 'pass' ? '通过' : '待复查') + ' · ' + check.reason) : '待补核');
      })));
  }
  if (parcel.stage !== 'open') return panel;
  if (!parcel.scan || parcel.scan.discrepancies.length) {
    panel.append(node('p', '先由仓内核对岗位提交一致的实扫记录。', 'note'));
    return panel;
  }
  panel.append(actionForm('保存清单裁决', [
    { name: 'id', label: '查验清单', options: parcel.items.map(item => [item.id, item.id]), initial: parcel.items[0].id },
    { name: 'outcome', label: '裁决', options: resultChoices, initial: 'pass' },
    reason('查验依据')
  ], form => context.submit('decide', form)));
  if (gate === 'south') {
    const rebate = parcel.items.filter(item => item.regime === 'rebate');
    panel.append(actionForm('保存远程专项查验', [
      { name: 'id', label: '退税清单', options: rebate.map(item => [item.id, item.id]), initial: rebate[0]?.id },
      { name: 'outcome', label: '结论', options: resultChoices, initial: 'pass' },
      reason('专项查验依据')
    ], form => context.submit('remoteCheck', form)));
  }
  return panel;
}
