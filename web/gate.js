import { box,button,clock,el,form,label,metric,panel,pick,status,table,timeInput } from './elements.js';
import { read,refresher,transaction } from './channel.js';
import { outstanding,remember,forget } from './outbox.js';

function gateForm(item,data,mode,send) {
  const people=box('people',item.people,{ type:'number',min:1,max:6,required:true });
  const fields=[label('现场人数',people),label('办理分钟',timeInput(data.minute)),
    label('现场说明',box('note','',{ required:true,maxlength:160 }))];
  if (mode === 'return') fields.push(label('归还情形',pick('reason',[['normal','正常归还'],['early','提前折返']])));
  const submit=mode === 'entry' ? '确认入场':'确认归还';
  const node=form(fields,submit,values => send({
    action:mode === 'entry' ? 'admit':'return',station:mode,id:item.id,
    sequence:data.sequence,minute:Number(values.minute),people:Number(values.people),
    note:values.note,...(mode === 'return' ? { reason:values.reason }:{}),
  }));
  if (mode === 'entry' && item.closed) {
    node.querySelector('button').disabled=true;
  }
  return panel(el('h2',{},item.id+' · '+item.contact),
    metric([['预约人数',item.people],['步道',item.title],['最晚放行',clock(item.window.last)],['约定归还',clock(item.window.end)]]),
    item.closed ? status('步道已关闭，归还仍可办理。',true):null,node);
}
export async function gate(root,mode,signal) {
  const feedback=el('div',{ 'aria-live':'polite' });
  const recovery=el('div');
  const region=el('div');
  const editor=el('div');
  let chosen=null;
  let turn=0;
  function drain() {
    const rows=outstanding(mode);
    if (!rows.length) {
      // A notice is kept only when this visit actually finished a check.
      if (recovery.dataset.open === 'yes') recovery.replaceChildren(status('未确认办理已核对完毕。'));
      return;
    }
    const open=button('核对未确认办理（'+rows.length+'）');
    open.addEventListener('click',async() => {
      open.disabled=true;
      recovery.dataset.open='yes';
      try {
        const { showRecovery }=await import('./recover.js');
        await showRecovery(recovery,{ station:mode,rows,signal,onFresh:async id => {
          chosen=id;
          drain();
          await reload();
        },onResolved:() => {
          drain();
          reload().catch(error => {
            if (!signal.aborted) feedback.replaceChildren(status(error.message,true));
          });
        } });
      } catch (error) {
        if (!signal.aborted) recovery.replaceChildren(status(error.message,true));
      } finally { open.disabled=false; }
    });
    recovery.replaceChildren(panel(el('h2',{},'未确认办理'),open));
  }
  const sender=transaction({ signal,feedback,
    onReceipt:async(receipt,body,key) => {
      forget(mode,key);
      drain();
      chosen=null;
      await reload();
    },
    onReject:reject,
  });
  const send=(body) => {
    if (sender.unsettled()) return;
    const key=crypto.randomUUID();
    remember(mode,key,body);
    return sender.run(body,key);
  };
  function reject(error,body,key) {
    if (error instanceof TypeError) return;
    forget(mode,key);
    drain();
  }
  async function reload() {
    const index=++turn;
    const data=await read(mode,{ signal });
    if (signal.aborted || index !== turn) return;
    region.dataset.sequence=data.sequence;
    const items=data.eligible;
    const candidates=items.map(item => {
      const select=button('办理 '+item.id);
      select.addEventListener('click',() => {
        if (sender.unsettled()) return;
        chosen=item.id;
        editor.replaceChildren(gateForm(item,data,mode,send));
      });
      return [item.id,item.contact,item.title,item.people,item.readiness.reason,
        mode === 'entry' ? clock(item.window.last):clock(item.admitted),select];
    });
    region.replaceChildren(el('p',{},'现场时钟 '+clock(data.minute)+' · 第 '+data.sequence+' 版'),
      items.length ? table(mode === 'entry' ? '待入场团队':'待归还团队',
        ['预约号','简称','步道','人数','状态',mode === 'entry' ? '最晚入场':'入场时点','办理'],candidates)
        : status('当前没有待办团队。'));
    const current=items.find(item => item.id === chosen);
    if (current) editor.replaceChildren(gateForm(current,data,mode,send));
    else editor.replaceChildren();
  }
  root.replaceChildren(el('h1',{},mode === 'entry' ? '入场核验':'归还核验'),
    feedback,recovery,region,editor,refresher('刷新岗位待办',signal,reload,feedback));
  drain();
  await reload();
}
