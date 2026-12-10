import { button,clock,el,metric,status,table } from './elements.js';
import { params,read } from './channel.js';
import { forget } from './outbox.js';

// Loaded only after the operator opens the unconfirmed entry, so an ordinary
// shift never pays for recovery evidence it does not need.
const actionNames={ admit:'入场',return:'归还' };
const events={ reserve:'预约',cancel:'取消',admit:'入场',return:'归还',alert:'开放调整',tick:'现场时钟' };
const stations={ visitor:'访客',entry:'入场岗',return:'归还岗',control:'运营岗' };

function evidenceTable(title,rows) {
  return table(title,['版次','时点','动作','岗位','人数','说明'],
    rows.map(row => [row.sequence,clock(row.minute),events[row.action],stations[row.station],row.people,row.note]));
}
function facts(record) {
  return metric([['预约人数',record.people],['实际入场',clock(record.admitted)],['实际归还',clock(record.returned)],
    ['当前状态',record.status]]);
}
async function card(row,station,signal,onFresh,onResolved) {
  const node=el('section',{ 'aria-label':'未确认办理 '+row.id });
  const data=await read('operation?'+params({ key:row.key,id:row.id,action:row.action,station }),{ signal });
  if (signal.aborted) return node;
  node.dataset.recovery=data.state;
  const settle=text => () => {
    forget(station,row.key);
    node.replaceChildren(el('h3',{},data.id+' · 已核对'),status(text));
    onResolved?.();
  };
  if (data.state === 'confirmed') {
    const done=button('收起原回执核对');
    done.addEventListener('click',settle('原回执已核对。'));
    node.append(el('h3',{},data.id+' · 原提交已确认'),
      status('系统已保存原办理回执，核实归还事实以该回执为准。'),
      metric([['原回执版次',data.receipt.sequence],['原办理分钟',clock(data.receipt.minute)],['系统当前版次',data.version]]),
      data.record ? facts(data.record):status('原回执没有该号记录。',true),
      evidenceTable('原回执核对记录',data.checks),
      data.later.length ? evidenceTable('此后其他岗位记录',data.later):null,done);
    return node;
  }
  if (data.state === 'elsewhere') {
    const done=button('收起提示');
    done.addEventListener('click',settle('已保留其他岗位的确认。'));
    node.append(el('h3',{},data.id+' · 其他岗位已正式确认'),
      status('系统已有该团队的'+actionNames[data.action]+'记录，来自另一办理凭证；旧页面恢复不会退回后续记录。'),
      facts(data.current),data.transition ? status('确认时点 '+clock(data.transition.minute)+' · 第 '+data.transition.sequence+' 版'):null,
      evidenceTable('该号当前现场记录',data.checks),done);
    return node;
  }
  if (data.state === 'open' || data.state === 'blocked') {
    const ready=data.ready;
    const fresh=button('按当前版次重新办理');
    if (!ready.ready) fresh.disabled=true;
    fresh.addEventListener('click',() => {
      forget(station,row.key);
      onFresh(data.id);
      node.replaceChildren(el('h3',{},data.id+' · 已按第 '+data.version+' 版重新打开'),
        status('请依当前现场重新核对并提交，旧页面内容不会自动释放容量。'));
    });
    // Without a valid basis the operator may still close the entry; closing it
    // never stands in for the missing confirmation.
    const dismiss=button('收起此条（未办理）');
    dismiss.addEventListener('click',settle('已收起；未办理的旧提交不会释放现场容量。'));
    node.append(el('h3',{},data.id+' · 原提交未被接收'),
      status('系统没有该办理的回执。不能仅凭旧页面假定全员已'+actionNames[data.action]+'。',true),
      metric([['系统当前版次',data.version],['现场时钟',clock(data.minute)],['该号当前状态',data.current.status],
        ['当前依据',ready.reason]]),
      facts(data.current),
      ready.ready ? null:status('当前不具备有效办理依据，请先处理其他现场事项。',true),
      fresh,dismiss);
    return node;
  }
  const done=button('收起提示');
  done.addEventListener('click',settle('已收起。'));
  node.append(el('h3',{},data.id+' · 当前无待办理事项'),
    status('系统没有原办理回执，该团队目前也不是可'+actionNames[data.action]+'状态。'),
    facts(data.current),done);
  return node;
}
export async function showRecovery(root,{ station,rows,signal,onFresh,onResolved }) {
  const notice=status('正在向系统查询原办理回执…');
  const cards=[];
  root.replaceChildren(el('h2',{},'未确认办理核对'),notice);
  for (const row of rows) {
    try { cards.push(await card(row,station,signal,onFresh,onResolved)); }
    catch (error) { if (!signal.aborted) cards.push(status(row.id+' · '+error.message,true)); }
  }
  if (signal.aborted) return;
  root.replaceChildren(el('h2',{},'未确认办理核对'),
    el('p',{ class:'muted' },'核对读取系统当前版次；未经重新确认，不会释放现场容量。'),...cards);
}
