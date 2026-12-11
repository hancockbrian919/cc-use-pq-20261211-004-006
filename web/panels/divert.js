import { actionForm, facts, node, gateTitles, gateOptions } from '../components.js';

export function render(parcel, context) {
  const panel = node('div');
  const gate = parcel.targetGate ?? 'east';
  panel.append(node('h3', '目标口岸与封签内改道'),
    node('p', '当前目标 ' + gateTitles[gate] + ' · 封签 ' + parcel.seal, 'meta'));
  const remoteLines = parcel.items.filter(item => item.regime === 'rebate');
  const checks = [
    '普通清单查验结论随箱有效：'
      + parcel.items.filter(item => parcel.decisions[item.id]?.outcome === 'pass').length
      + '/' + parcel.items.length + ' 份通过',
    '人工复查安检结论随箱有效：'
      + (parcel.inspection?.method === 'manual' ? '已完成' : '未完成'),
    '南侧退税专项查验（' + remoteLines.length + ' 份退税清单）：'
      + remoteLines.filter(item => parcel.remoteChecks?.[item.id]?.outcome === 'pass').length
      + '/' + remoteLines.length + ' 份确认'
  ];
  panel.append(facts(checks));
  if (parcel.stage === 'dispatched') {
    panel.append(node('p', '已交接货物不可改道。', 'note'));
    return panel;
  }
  panel.append(node('p', '改道不更换物理封签、不重置实测实扫；不符项目自动转待补核，旧航班预留同步释放。', 'note'));
  panel.append(actionForm('办理改道', [
    { name: 'gate', label: '新目标口岸', options: gateOptions, initial: gate === 'east' ? 'south' : 'east' },
    { name: 'reason', label: '改道通知依据' }
  ], form => context.submit('divert', form)));
  return panel;
}
