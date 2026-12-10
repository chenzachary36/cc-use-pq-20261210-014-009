import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { openStore } from '../station/storage.js';
import { operation } from '../station/recovery.js';

const file=t => {
  const dir=mkdtempSync(join(tmpdir(),'trail-recovery-'));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  return join(dir,'trail.sqlite');
};
const reserve={ action:'reserve',route:'ridge',slot:'early',people:4,youngest:20,
  proof:'recovery-proof-a',contact:'合成团',confirmed:true,sequence:0,minute:420 };
const back={ action:'return',station:'return',id:'T0001',people:4,minute:675,sequence:2,
  note:'全员折返',reason:'early' };

function prepared(t) {
  const store=openStore(file(t));
  t.after(() => store.close());
  store.accept('recovery-operation-reserve',reserve);
  store.accept('recovery-operation-admit',{ action:'admit',station:'entry',id:'T0001',people:4,
    minute:510,sequence:1,note:'现场核对' });
  return store;
}

test('原归还已确认时按原凭证找回原回执及当时的核对记录',t => {
  const store=prepared(t);
  store.accept('recovery-operation-return',back);
  store.accept('recovery-operation-later',{ action:'tick',station:'control',sequence:3,minute:680 });
  const found=operation(store,{ key:'recovery-operation-return',action:'return',station:'return' });
  assert.equal(found.state,'confirmed');
  assert.equal(found.receipt.sequence,3);
  assert.equal(found.receipt.phase,'returned');
  assert.equal(found.record.returnNote,'全员折返');
  assert.equal(found.record.returned,675);
  // The frozen inspection is the version the receipt committed, not the live one.
  assert.deepEqual(found.checks.map(row => row.sequence),[1,2,3]);
  assert.equal(found.version,4);
  // Only this group's later records are attached; shift-wide actions are not.
  assert.deepEqual(found.later.map(row => row.sequence),[]);
  store.accept('recovery-operation-adjust',{ action:'alert',station:'control',route:'ridge',
    closed:true,minute:690,sequence:4,note:'合成天气' });
  const tail=operation(store,{ key:'recovery-operation-return',action:'return',station:'return' });
  assert.deepEqual(tail.later.map(row => row.action),[]);
  assert.equal(tail.version,5);
  assert.equal(tail.record.returned,675);
  assert.throws(() => operation(store,{ key:'recovery-operation-return',action:'admit',station:'entry' }),
    { code:'replay',status:409 });
});

test('原提交未被接收时不出现回执，只给出当前有效依据与现场记录',t => {
  const store=prepared(t);
  const missing=operation(store,{ key:'recovery-operation-absent',id:'T0001',action:'return',station:'return' });
  assert.equal(missing.state,'open');
  assert.equal(missing.receipt,null);
  assert.equal(missing.record,null);
  assert.equal(missing.current.phase,'inside');
  assert.equal(missing.ready.ready,true);
  assert.deepEqual(missing.checks.map(row => row.action),['reserve','admit']);
  // The group is already returned under another key: the stale draft is not open.
  store.accept('recovery-operation-return',back);
  const later=operation(store,{ key:'recovery-operation-absent',id:'T0001',action:'return',station:'return' });
  assert.equal(later.state,'elsewhere');
  assert.equal(later.current.returned,675);
  assert.equal(later.transition.sequence,3);
});

test('未确认依据不成立时说明当前依据而不是假定已办理',t => {
  const store=prepared(t);
  store.accept('recovery-operation-close',{ action:'alert',station:'control',route:'ridge',
    closed:true,minute:520,sequence:2,note:'合成天气' });
  // T0001 is already inside: an old admit draft belongs to another key.
  const held=operation(store,{ key:'recovery-operation-nothing',id:'T0001',action:'admit',station:'entry' });
  assert.equal(held.state,'elsewhere');
  assert.equal(held.receipt,null);
  assert.equal(held.current.phase,'inside');
  // A still-held group has no valid return basis at all.
  store.accept('recovery-operation-second',{ action:'reserve',route:'grove',slot:'late',people:2,
    youngest:9,proof:'recovery-proof-b',contact:'后到团',confirmed:true,sequence:3,minute:520 });
  const absent=operation(store,{ key:'recovery-operation-nothing-2',id:'T0002',action:'return',station:'return' });
  assert.equal(absent.state,'unavailable');
  assert.equal(absent.current.phase,'held');
  assert.equal(absent.receipt,null);
  const next=operation(store,{ key:'recovery-operation-nothing-3',id:'T0001',action:'return',station:'return' });
  assert.equal(next.state,'open');
  assert.equal(next.ready.reason,'尚在归还时限内');
});

test('恢复查询拒绝错误岗位、未知动作与无效凭证，且不写入任何状态',t => {
  const store=prepared(t);
  const before=store.latest().sequence;
  assert.throws(() => operation(store,{ key:'recovery-operation-return',action:'return',station:'entry' }),{ code:'station',status:403 });
  assert.throws(() => operation(store,{ key:'recovery-operation-return',action:'alert',station:'control' }),{ code:'action' });
  assert.throws(() => operation(store,{ key:'short',action:'return',station:'return' }),{ code:'token' });
  assert.throws(() => operation(store,{ key:'recovery-operation-absent',id:'T0099',action:'return',station:'return' }),{ code:'missing',status:404 });
  assert.equal(store.latest().sequence,before);
});
