import { button,status } from './elements.js';

export const params=fields => new URLSearchParams(fields).toString();
export async function read(path,opts={}) {
  const response=await fetch('/api/'+path,opts);
  const payload=await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.message),{ code:payload.code,details:payload.details });
  return payload;
}
export function updateRequest(body,key) {
  return read('operate',{ method:'POST',headers:{ 'Content-Type':'application/json','X-Operation-Id':key },body:JSON.stringify(body) });
}
export function transaction({ signal,feedback,onReceipt,onReject }) {
  let pending=null;
  let busy=false;
  async function dispatch() {
    if (busy || pending === null) return;
    busy=true;
    const current=pending;
    try {
      const receipt=await updateRequest(current.body,current.key);
      pending=null;
      if (signal.aborted) return;
      feedback.replaceChildren(status('现场确认 · 第 '+receipt.sequence+' 版'));
      await onReceipt?.(receipt,current.body,current.key);
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof TypeError)) {
        pending=null;
        await onReject?.(error,current.body,current.key);
      }
      feedback.replaceChildren(status(pending ? '确认尚未收到，保留原办理内容。':error.message,true));
      if (pending) {
        const retry=button('重试原办理');
        retry.addEventListener('click',dispatch);
        feedback.append(retry);
      }
    } finally { busy=false; }
  }
  return {
    run(body,key=crypto.randomUUID()) {
      if (busy || pending) return;
      pending={ key,body };
      return dispatch();
    },
    unsettled:() => Boolean(pending || busy),
  };
}
export function refresher(label,signal,action,area) {
  const item=button(label);
  item.addEventListener('click',async () => {
    if (item.disabled) return;
    item.disabled=true;
    try { await action(); }
    catch (error) { if (!signal.aborted) area.replaceChildren(status(error.message,true)); }
    finally { item.disabled=false; }
  });
  return item;
}
