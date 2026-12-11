import { actionForm, facts, node, resultChoices, reason, gateTitles } from '../components.js';

const screeningMethods = [['xray', '通道判图'], ['manual', '人工复查']];

export function render(parcel, context) {
  const panel = node('div');
  const controlled = parcel.items.some(item => item.handling === 'controlled');
  const gate = parcel.targetGate ?? 'east';
  const manualRequired = controlled || gate === 'south';
  const hint = gate === 'south'
    ? '南侧远程口岸 · 整箱不论是否含受限货均须人工复查'
    : controlled ? '受限货 · 须人工复查' : '普通货 · 支持通道判图或人工复查';
  panel.append(node('h3', '整箱航空安检'),
    node('p', gateTitles[gate] + ' · ' + hint, 'note'));
  if (parcel.inspection) {
    const { method, outcome, reason: evidence } = parcel.inspection;
    panel.append(facts([
      screeningMethods.find(choice => choice[0] === method)[1],
      (outcome === 'pass' ? '通过' : '待复查') + ' · ' + evidence
    ]));
  } else if (gate === 'south') {
    panel.append(node('p', '原通道判图结论不满足远程口岸标准，待补核人工复查。', 'danger'));
  }
  if (parcel.stage !== 'open') return panel;
  if (!parcel.scan || parcel.scan.discrepancies.length) {
    panel.append(node('p', '先由仓内核对岗位提交一致的实扫记录。', 'note'));
    return panel;
  }
  panel.append(actionForm('保存安检', [
    { name: 'method', label: '安检方式', options: screeningMethods, initial: manualRequired ? 'manual' : 'xray' },
    { name: 'outcome', label: '安检结论', options: resultChoices, initial: 'pass' },
    reason('安检依据')
  ], form => context.submit('inspect', form)));
  return panel;
}
