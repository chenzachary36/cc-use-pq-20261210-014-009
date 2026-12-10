import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,mkdir,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { application } from '../station/server.js';

const base={ action:'reserve',route:'ridge',slot:'early',people:4,youngest:20,proof:'http-visit-proof',contact:'合成核验团',confirmed:true,minute:420,sequence:0 };
async function setup(t,db=':memory:') {
  const root=await mkdtemp(join(tmpdir(),'trail-http-'));
  const app=application(root,db);
  await new Promise((resolve,reject) => { app.once('error',reject); app.listen(0,'127.0.0.1',resolve); });
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    await rm(root,{ recursive:true,force:true });
  });
  const send=(path,options) => fetch('http://127.0.0.1:'+app.address().port+path,options);
  const get=async(path,status=200,error) => {
    const response=await send('/api/'+path);
    assert.equal(response.status,status);
    const data=await response.json();
    if (error) assert.equal(data.code,error);
    return data;
  };
  return { send,get,root };
}
function post(body,id='http-operation-one') {
  return { method:'POST',headers:{ 'Content-Type':'application/json','X-Operation-Id':id },body:JSON.stringify(body) };
}
async function expect(response,status,code) {
  assert.equal(response.status,status);
  const data=await response.json();
  if (code) assert.equal(data.code,code);
  return data;
}

test('公开入口处理名额、岗位、关闭、冻结复盘的完整交错',async t => {
  const { send,get }=await setup(t);
  const start=await get('home');
  assert.equal(start.routes.find(row => row.id === 'ridge').slots[0].remaining,8);
  const create=await expect(await send('/api/operate',post(base)),201);
  assert.equal(create.id,'T0001');
  await get('visitor?id=T0001',403,'proof');
  const read=await expect(await send('/api/visitor?id=T0001',{ headers:{ 'X-Visit-Proof':base.proof } }),200);
  assert.equal(read.phase,'held');
  assert.equal(read.proof,undefined);
  const entered={ action:'admit',id:create.id,station:'entry',people:4,minute:510,sequence:1,note:'现场实际进入' };
  const done=await expect(await send('/api/operate',post(entered,'http-operation-two')),201);
  assert.equal(done.sequence,2);
  const replay=await expect(await send('/api/operate',post(entered,'http-operation-two')),200);
  assert.deepEqual(replay,done);
  await expect(await send('/api/operate',post({ ...entered,people:3 },'http-operation-two')),409,'replay');
  const close={ action:'alert',route:'ridge',station:'control',closed:true,minute:520,sequence:2,note:'合成天气' };
  await expect(await send('/api/operate',post(close,'http-operation-three')),201);
  const notice=await get('notice?route=ridge');
  assert.equal(notice.notice.closed,true);
  assert.equal(notice.notice.reason,'合成天气');
  const older=await get('report?version=1');
  assert.equal(older.totals.held,4);
  assert.equal(older.totals.inside,0);
  const live=await get('return');
  assert.equal(live.eligible[0].closed,true);
  assert.equal(live.eligible[0].readiness.ready,true);
  await expect(await send('/api/operate',post({ action:'return',id:create.id,station:'return',
    people:4,minute:530,sequence:3,note:'全团回到核验台',reason:'early' },'http-operation-four')),201);
  const original=await get('pending?version=3&route=ridge');
  assert.equal(original.rows[0].people,4);
  assert.equal((await get('pending')).rows.length,0);
  assert.equal((await get('reconcile?route=ridge')).routes[0].running,0);
  const exportFile=await send('/api/report.csv?version=3');
  assert.equal(exportFile.status,200);
  assert.match(exportFile.headers.get('content-disposition'),/trail-summary.csv/);
  const text=await exportFile.text();
  assert.match(text,/"核对版次","3"/);
  assert.match(text,/"青石观景道","4","0","4","0"/);
});

test('HTTP 输入解析、拒绝与资源缓存合同',async t => {
  const { send,get,root }=await setup(t);
  await expect(await send('/api/operate',{ method:'POST',body:'普通字串' }),415,'format');
  await expect(await send('/api/operate',{ ...post(base),body:'{' }),400,'json');
  await expect(await send('/api/operate',{ ...post(base),body:'null' }),400,'json');
  await expect(await send('/api/operate',{ ...post(base),body:'[]' }),400,'json');
  await expect(await send('/api/operate',post({ ...base,contact:'过'.repeat(4000) })),413,'body');
  await expect(await send('/api/operate',post({ ...base,minute:419 })),422,'number');
  await expect(await send('/api/operate',post(base)),201);
  assert.equal((await get('home')).sequence,1);
  await get('report?version=-1',422,'number');
  await get('report?version=2',422,'number');
  await get('evidence?size=1.0',422,'number');
  await get('pending?route=unknown',404,'missing');
  await get('unavailable',404,'path');
  await expect(await send('/api/home',{ method:'POST' }),405,'method');
  await mkdir(join(root,'js'));
  await writeFile(join(root,'js/trail-sample.js'),'export const landmark = 1;');
  await writeFile(join(root,'index.html'),'<title>归途核验</title>');
  await writeFile(join(root,'style.css'),'body{margin:0}');
  for (const path of ['/','/entry','/return','/control','/record?id=T0001']) {
    const response=await send(path);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.match(await response.text(),/归途核验/);
  }
  const bundle=await send('/js/trail-sample.js');
  assert.match(bundle.headers.get('cache-control'),/immutable/);
  assert.equal(await bundle.text(),'export const landmark = 1;');
  const sheet=await send('/style.css');
  assert.equal(sheet.headers.get('content-type'),'text/css; charset=utf-8');
});

test('重启后可按原办理凭证取回回执，未接收的凭证只给当前办理依据',async t => {
  const dir=await mkdtemp(join(tmpdir(),'trail-http-'));
  const database=join(dir,'trail.sqlite');
  t.after(() => rm(dir,{ recursive:true,force:true }));
  async function boot() {
    const app=application(dir,database);
    await new Promise((resolve,reject) => { app.once('error',reject); app.listen(0,'127.0.0.1',resolve); });
    return { app,origin:'http://127.0.0.1:'+app.address().port };
  }
  const first=await boot();
  try {
    const send=(path,options) => fetch(first.origin+path,options);
    assert.equal((await send('/api/operate',post(base,'restart-reserve-key'))).status,201);
    assert.equal((await send('/api/operate',post({ action:'admit',id:'T0001',station:'entry',
      people:4,minute:510,sequence:1,note:'现场核对' },'restart-admit-key'))).status,201);
    assert.equal((await send('/api/operate',post({ action:'return',id:'T0001',station:'return',
      people:4,minute:675,sequence:2,note:'全员折返',reason:'early' },'restart-return-key'))).status,201);
    // The receipt was committed but the workstation never saw the response.
    assert.equal((await send('/api/operate',post({ action:'tick',station:'control',minute:680,
      sequence:3 },'restart-clock-key'))).status,201);
  } finally {
    await new Promise(resolve => first.app.close(resolve));
  }
  const second=await boot();
  try {
    const get=async path => {
      const response=await fetch(second.origin+'/api/'+path);
      assert.equal(response.status,200,path);
      return response.json();
    };
    const found=await get('operation?key=restart-return-key&action=return&station=return');
    assert.equal(found.state,'confirmed');
    assert.equal(found.receipt.sequence,3);
    assert.equal(found.record.returned,675);
    assert.equal(found.record.returnNote,'全员折返');
    assert.deepEqual(found.checks.map(row => row.action),['reserve','admit','return']);
    assert.equal(found.version,4);
    const missing=await get('operation?key=restart-never-sent&id=T0001&action=return&station=return');
    assert.equal(missing.state,'elsewhere');
    assert.equal(missing.current.returned,675);
    assert.equal(missing.receipt,null);
    // A later reservation is still open and gets the live version.
    const send=(path,options) => fetch(second.origin+path,options);
    assert.equal((await send('/api/operate',post({ ...base,route:'ridge',slot:'late',people:2,
      youngest:20,proof:'http-visit-proof-b',contact:'后到团',sequence:4,minute:680 },'restart-second-key'))).status,201);
    const open=await get('operation?key=restart-open-key&id=T0002&action=admit&station=entry');
    assert.equal(open.state,'blocked');
    assert.equal(open.ready.reason,'等候放行时段');
    assert.equal(open.current.status,'预约有效');
    assert.equal(open.record,null);
    const wrongStation=await fetch(second.origin+'/api/operation?key=restart-return-key&action=return&station=entry');
    assert.equal(wrongStation.status,403);
    assert.equal((await wrongStation.json()).code,'station');
  } finally {
    await new Promise(resolve => second.app.close(resolve));
  }
});
