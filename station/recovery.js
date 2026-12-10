import { verify } from '../trail/guards.js';
import { entryReadiness,returnReadiness } from './checkpoint.js';
import { evidence,record } from './views.js';

// Each workstation keeps the operation key of a submission whose response was
// never observed. The key is the only durable handle: if a receipt exists the
// original submission was committed; if not, the store never accepted it.
// Recovery always reports the live record, so an older page cannot roll back a
// confirmation that another terminal recorded later.
const modes={
  admit:{ station:'entry',from:'held',to:'inside' },
  return:{ station:'return',from:'inside',to:'returned' },
};
const readiness=(state,group,action) => action === 'return'
  ? returnReadiness(state,group):entryReadiness(state,group);
const same=(action) => row => row.action === (action === 'return' ? 'return':'admit');

export function operation(store,{ key,id,action,station }) {
  verify(typeof key === 'string' && /^[a-zA-Z0-9-]{12,90}$/.test(key),'token','需要有效办理凭证');
  const mode=Object.hasOwn(modes,action) ? modes[action]:null;
  verify(mode,'action','原办理动作无效');
  verify(station === mode.station,'station','原办理岗位不符',403);
  const live=store.latest();
  const receipt=store.receipt(key);
  if (receipt) {
    verify(receipt.phase === mode.to,'replay','该办理凭证确认的不是此动作',409);
    const original=store.at(receipt.sequence);
    const gid=receipt.id;
    const group=original.groups[gid];
    const current=live.groups[gid];
    return {
      state:'confirmed',action,version:live.sequence,minute:live.minute,id:gid,receipt,
      record:group ? record(original,gid):null,
      current:current ? record(live,gid):null,
      checks:evidence(original,{ id:gid,size:40 }).rows,
      later:evidence(live,{ id:gid,after:receipt.sequence,size:40 }).rows,
      ready:current ? readiness(live,current,action):null,
    };
  }
  verify(typeof id === 'string' && Object.hasOwn(live.groups,id),'missing','没有此预约',404);
  const group=live.groups[id];
  const rows=evidence(live,{ id,size:40 }).rows;
  const transition=rows.filter(same(action)).at(-1) ?? null;
  const ready=readiness(live,group,action);
  let state;
  if (group.phase === mode.from) state=ready.ready ? 'open':'blocked';
  else if (transition) state='elsewhere';
  else state='unavailable';
  return {
    state,action,version:live.sequence,minute:live.minute,id,receipt:null,record:null,
    current:record(live,id),checks:rows,transition,ready,
  };
}
