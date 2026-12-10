import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { application } from '../station/server.js';
import { instrument } from './profile.js';

const action=(page,name) => page.getByRole('button',{ name,exact:true });
const heading=(page,name) => page.getByRole('heading',{ name,exact:true });
const ready=(page,version) => page.locator('[data-sequence="'+version+'"]').waitFor();
const recoverButton=(page,count) => action(page,'核对未确认办理（'+count+'）');

async function get(origin,path) {
  const response=await fetch(origin+'/api/'+path);
  assert.equal(response.status,200,path);
  return response.json();
}
async function post(origin,body,key) {
  const response=await fetch(origin+'/api/operate',{ method:'POST',
    headers:{ 'Content-Type':'application/json','X-Operation-Id':key },body:JSON.stringify(body) });
  if (response.status !== 201) assert.fail(key+' · '+(await response.text()));
  return response.json();
}
// Two further teams are prepared through the real HTTP contract so the return
// desk has a later on-site todo to explain alongside a recovered operation.
async function extraTeams(origin) {
  const grove=await post(origin,{ action:'reserve',route:'grove',slot:'late',people:2,youngest:9,
    proof:'acceptance-visit-proof-b',contact:'晚风队',confirmed:true,minute:420,sequence:1 },'acceptance-reserve-b');
  const fern=await post(origin,{ action:'reserve',route:'fern',slot:'early',people:2,youngest:9,
    proof:'acceptance-visit-proof-c',contact:'溪边队',confirmed:true,minute:420,sequence:2 },'acceptance-reserve-c');
  assert.deepEqual([grove.id,fern.id],['T0002','T0003']);
}
async function booking(visitor,origin) {
  await visitor.step('游客手机冷开',async page => {
    await page.goto(origin);
    await ready(page,0);
    await heading(page,'归途步道服务台').waitFor();
    await action(page,'选择青石观景道').waitFor();
  },true);
  await visitor.step('选时段按需打开告知',async page => {
    await action(page,'选择青石观景道').click();
    await action(page,'查阅完整安全告知').click();
    await heading(page,'青石观景道 · 安全告知').waitFor();
    await page.getByLabel('团队人数').fill('4');
    await page.getByLabel('最小年龄').fill('17');
    await page.getByLabel('团队简称').fill('晨行队');
    await page.getByLabel('已确认安全告知').check();
  });
  await visitor.step('原预约回执丢失后的重试',async page => {
    let key;
    await page.route('**/api/operate',async route => {
      key=route.request().headers()['x-operation-id'];
      const response=await route.fetch();
      assert.equal(response.status(),201);
      await route.abort('connectionreset');
    },{ times:1 });
    await action(page,'确认预约').click();
    await action(page,'重试原办理').waitFor();
    const next=page.waitForResponse(response => response.url().endsWith('/api/operate'));
    await action(page,'重试原办理').click();
    const response=await next;
    assert.equal(response.status(),200);
    assert.equal(response.request().headers()['x-operation-id'],key);
    await ready(page,1);
    await heading(page,'预约有效').waitFor();
  });
}
async function admit(entrance,origin) {
  await entrance.step('现场打开入场核验',async page => {
    await page.goto(origin+'/entry');
    await ready(page,3);
    await action(page,'办理 T0001').click();
    await page.getByLabel('办理分钟').fill('510');
    await page.getByLabel('现场人数').fill('3');
    await page.getByLabel('现场说明').fill('现场核对');
    await action(page,'确认入场').click();
    await page.getByRole('alert').filter({ hasText:'现场人数与预约不一致' }).waitFor();
    await page.getByLabel('现场人数').fill('4');
    await action(page,'确认入场').click();
    await ready(page,4);
  },true);
  await entrance.step('同场再确认另一团入场',async page => {
    await action(page,'办理 T0003').click();
    await page.getByLabel('办理分钟').fill('510');
    await page.getByLabel('现场说明').fill('溪边队全员到场');
    await action(page,'确认入场').click();
    await ready(page,5);
  });
}
async function closure(ops,origin) {
  await ops.step('关闭后仍需核对在途',async page => {
    await page.goto(origin+'/control');
    await ready(page,5);
    await page.getByLabel('步道',{ exact:true }).selectOption('ridge');
    await page.getByLabel('调整依据').fill('合成天气提示');
    await page.getByLabel('操作分钟').fill('520');
    await action(page,'发布开放说明').click();
    await ready(page,6);
    await page.getByLabel('推进分钟').fill('670');
    await action(page,'推进现场时钟').click();
    await ready(page,7);
  },true);
  await ops.step('打开未归还和时间曲线',async page => {
    await action(page,'核对尚未归还团队').click();
    await page.getByRole('table',{ name:'尚未归还团队' }).getByText('10 分钟').waitFor();
    await action(page,'查看入离场变化').click();
    await action(page,'渲染在途曲线').click();
    await page.locator('canvas').waitFor();
  });
}

// The returning desk loses its response after the server committed. The page
// is closed and reopened slowly; the original key must resolve to the receipt,
// while the ordinary todo list still explains the remaining on-site work.
async function recoveredReturn(client,origin,split) {
  let key;
  await client.step('归还回执丢失后关页',async page => {
    await page.goto(origin+'/return');
    await ready(page,7);
    await action(page,'办理 T0003').click();
    await page.getByLabel('归还情形').selectOption('early');
    await page.getByLabel('现场说明').fill('溪边队全员折返');
    await page.getByLabel('办理分钟').fill('675');
    await page.route('**/api/operate',async route => {
      key=route.request().headers()['x-operation-id'];
      const response=await route.fetch();
      assert.equal(response.status(),201);
      await route.abort('connectionreset');
    },{ times:1 });
    await action(page,'确认归还').click();
    await action(page,'重试原办理').waitFor();
  },true);
  await client.step('仅凭本地办理凭证关掉工作台',async page => {
    const rows=await page.evaluate(() => JSON.parse(localStorage.getItem('trail-unconfirmed-return')));
    assert.equal(rows.length,1);
    assert.deepEqual([rows[0].id,rows[0].action,rows[0].key],['T0003','return',key]);
    assert.equal(rows[0].body,undefined);
  });
  await client.step('低速重开归还台并进入未确认事项',async page => {
    await page.goto(origin+'/return');
    await ready(page,8);
    // A later on-site todo is still there and operable next to the entry.
    await page.getByRole('table',{ name:'待归还团队' }).getByRole('button',{ name:'办理 T0001' }).waitFor();
    // At the first operable todo, before the entry is opened, the desk has
    // loaded only its ordinary scripts: the recovery evidence is still unread.
    const loaded=await page.evaluate(() => performance.getEntriesByType('resource')
      .filter(row => new URL(row.name).pathname.startsWith('/js/'))
      .reduce((sum,row) => sum+row.encodedBodySize,0));
    if (split) assert.ok(loaded <= 18*1024,'未进入待确认事项时脚本正文 '+loaded);
    await recoverButton(page,1).click();
    await heading(page,'T0003 · 原提交已确认').waitFor();
    await page.getByText('系统已保存原办理回执，核实归还事实以该回执为准。').waitFor();
    await page.getByRole('region',{ name:'原回执核对记录' }).getByText('归还',{ exact:true }).waitFor();
    await page.getByText('原回执版次').waitFor();
    await action(page,'收起原回执核对').click();
    await page.getByText('未确认办理已核对完毕。').waitFor();
    await page.getByRole('button',{ name:/核对未确认办理/ }).waitFor({ state:'detached' });
  },'fresh');
  const data=await get(origin,'operation?key='+encodeURIComponent(key)+'&action=return&station=return');
  assert.equal(data.state,'confirmed');
  assert.equal(data.record.phase,'returned');
  assert.equal(data.record.returned,675);
  assert.ok(data.checks.some(row => row.action === 'return'));
  await client.step('重启后按原号查回执与核对记录',async page => {
    await page.goto(origin+'/record?id=T0003');
    await heading(page,'T0003 · 已归还').waitFor();
    await page.getByText('实际归还').waitFor();
    await page.getByRole('button',{ name:'展开此号现场原据' }).click();
    await page.getByRole('region',{ name:'现场原据' }).getByText('归还',{ exact:true }).waitFor();
    await page.getByRole('region',{ name:'现场原据' }).getByText('溪边队全员折返').waitFor();
  },true);
  return key;
}

// The same desk reopened with nothing outstanding: no recovery entry, no
// recovery code or evidence request, and the ordinary todo is operable.
async function plainRestore(client,origin) {
  const phase=await client.step('无未确认事项直接重开归还台',async page => {
    await page.goto(origin+'/return');
    await ready(page,8);
    assert.equal(await page.getByRole('button',{ name:/核对未确认办理/ }).count(),0);
    assert.equal(await page.getByRole('button',{ name:/原提交|收起/ }).count(),0);
    await page.getByRole('table',{ name:'待归还团队' }).getByRole('button',{ name:'办理 T0001' }).click();
    await heading(page,'T0001 · 晨行队').waitFor();
  },'fresh');
  assert.ok(!phase.scripts.rows.some(row => row.path.includes('/recover-')),JSON.stringify(phase.scripts.rows));
  assert.ok(!phase.api.rows.some(row => row.path === '/api/operation'),JSON.stringify(phase.api.rows));
  assert.ok(!phase.requests.some(row => row.path === '/api/operation'),JSON.stringify(phase.requests));
  return phase;
}

// A submission that never reached the store must not be assumed complete from
// the old page. Reopening only offers a fresh confirmation on the live version.
async function unconfirmedEntry(client,origin) {
  let key;
  let freshKey;
  await client.step('入场回执丢失且系统未接收',async page => {
    await page.goto(origin+'/entry');
    await ready(page,8);
    await action(page,'办理 T0002').click();
    await page.getByLabel('办理分钟').fill('690');
    await page.getByLabel('现场说明').fill('傍晚入场核对');
    await page.route('**/api/operate',async route => {
      key=route.request().headers()['x-operation-id'];
      await route.abort('connectionreset');
    },{ times:1 });
    await action(page,'确认入场').click();
    await action(page,'重试原办理').waitFor();
  },true);
  await client.step('重开入场台不得凭旧页假定已入场',async page => {
    await page.goto(origin+'/entry');
    await ready(page,8);
    await recoverButton(page,1).click();
    await heading(page,'T0002 · 原提交未被接收').waitFor();
    await page.getByText('系统没有该办理的回执。不能仅凭旧页面假定全员已入场。').waitFor();
    const report=await get(origin,'report');
    assert.equal(report.totals.inside,4);
    assert.equal(report.totals.held,2);
    await page.getByText('当前依据').waitFor();
    await action(page,'按当前版次重新办理').click();
    await page.getByLabel('现场说明').fill('按当前版次重新核验');
    await page.getByLabel('办理分钟').fill('690');
    const next=page.waitForResponse(response => response.url().endsWith('/api/operate'));
    await action(page,'确认入场').click();
    freshKey=(await next).request().headers()['x-operation-id'];
    assert.notEqual(freshKey,key);
    await ready(page,9);
    await page.getByText('当前没有待办团队。').waitFor();
  },'fresh');
  const stale=await get(origin,'operation?key='+encodeURIComponent(key)+'&id=T0002&action=admit&station=entry');
  assert.equal(stale.state,'elsewhere');
  assert.equal(stale.current.admitted,690);
  const confirmed=await get(origin,'operation?key='+encodeURIComponent(freshKey)+'&id=T0002&action=admit&station=entry');
  assert.equal(confirmed.state,'confirmed');
  assert.equal(confirmed.record.admitted,690);
  return { stale:key,fresh:freshKey };
}

// Another terminal formally confirms the same group while this desk is down.
// Recovery reports that later confirmation; the old key can never revert it.
async function clash(stale,fresh,origin) {
  let key;
  await stale.step('失联归还台留下原办理凭证',async page => {
    await page.goto(origin+'/return');
    await ready(page,9);
    await action(page,'办理 T0001').click();
    await page.getByLabel('归还情形').selectOption('normal');
    await page.getByLabel('现场说明').fill('旧工作台现场核对');
    await page.getByLabel('办理分钟').fill('696');
    await page.route('**/api/operate',async route => {
      key=route.request().headers()['x-operation-id'];
      await route.abort('connectionreset');
    },{ times:1 });
    await action(page,'确认归还').click();
    await action(page,'重试原办理').waitFor();
  },true);
  await fresh.step('另一台归还台正式确认',async page => {
    await page.goto(origin+'/return');
    await ready(page,9);
    await action(page,'办理 T0001').click();
    await page.getByLabel('归还情形').selectOption('normal');
    await page.getByLabel('现场说明').fill('另一台归还台全员确认');
    await page.getByLabel('办理分钟').fill('700');
    await action(page,'确认归还').click();
    await ready(page,10);
    await page.getByRole('table',{ name:'待归还团队' }).getByRole('button',{ name:'办理 T0002' }).waitFor();
  },true);
  const phase=await stale.step('旧页重开只读其他岗位的确认',async page => {
    await page.goto(origin+'/return');
    await ready(page,10);
    const report=await get(origin,'report');
    assert.equal(report.totals.inside,2);
    assert.equal(report.totals.returned,6);
    await recoverButton(page,1).click();
    await heading(page,'T0001 · 其他岗位已正式确认').waitFor();
    await page.getByText(/旧页面恢复不会退回后续记录/).waitFor();
    await page.getByText('确认时点 11:40').waitFor();
    await page.getByRole('table',{ name:'待归还团队' }).getByRole('button',{ name:'办理 T0002' }).waitFor();
    await action(page,'收起提示').click();
    await page.getByText('未确认办理已核对完毕。').waitFor();
    await page.getByRole('button',{ name:/核对未确认办理/ }).waitFor({ state:'detached' });
    await page.getByRole('table',{ name:'待归还团队' }).getByRole('button',{ name:'办理 T0002' }).waitFor();
  },'fresh');
  // Recovery is read-only: no substitute submission is sent from the old page,
  // and the todo is re-read at the live version after the notice is dismissed.
  assert.equal(phase.requests.filter(row => row.path === '/api/operation').length,1,JSON.stringify(phase.requests));
  assert.ok(phase.requests.every(row => row.method === 'GET'),JSON.stringify(phase.requests));
  assert.ok(phase.requests.slice(-1)[0].path === '/api/return',JSON.stringify(phase.requests));
  const after=await get(origin,'report');
  assert.equal(after.totals.inside,2);
  assert.equal(after.totals.returned,6);
  const saved=await get(origin,'operation?key='+encodeURIComponent(key)+'&id=T0001&action=return&station=return');
  assert.equal(saved.state,'elsewhere');
  assert.equal(saved.current.returned,700);
  assert.equal(saved.transition.minute,700);
  await fresh.step('完成余下归还',async page => {
    await action(page,'办理 T0002').click();
    await page.getByLabel('归还情形').selectOption('normal');
    await page.getByLabel('现场说明').fill('晚风队全员返回');
    await page.getByLabel('办理分钟').fill('705');
    await action(page,'确认归还').click();
    await ready(page,11);
    await page.getByText('当前没有待办团队。').waitFor();
  });
  return key;
}
async function finishAudit(ops,origin) {
  let csv;
  await ops.step('旧版核对和实际归还归属',async page => {
    await action(page,'检查名额和现场计数').click();
    await page.getByLabel('核验步道').selectOption('ridge');
    await page.getByRole('table',{ name:'分段名额核对' }).waitFor();
    await action(page,'核对逐次入离场').click();
    await page.getByRole('table',{ name:'逐次入离场' }).getByText('T0001').waitFor();
    const start=page.waitForEvent('download');
    await page.getByRole('link',{ name:'下载本版 CSV' }).click();
    const download=await start;
    const pieces=[];
    for await (const portion of await download.createReadStream()) pieces.push(portion);
    csv=Buffer.concat(pieces).toString();
    assert.ok(csv.includes('"7","演练分钟","670"'));
    await action(page,'刷新当班记录').click();
    await ready(page,11);
    await action(page,'翻阅当班原据').click();
    await page.getByLabel('页长').selectOption('30');
    await page.getByRole('table',{ name:'现场原据' }).getByText('归还',{ exact:true }).first().waitFor();
    const tail=await page.getByRole('region',{ name:'现场原据' }).innerText();
    assert.ok(tail.includes('T0003') && tail.includes('T0002'),tail.slice(-400));
  });
  const frozen=await get(origin,'report?version=7');
  const current=await get(origin,'report');
  const check=await get(origin,'reconcile?route=ridge');
  assert.equal(frozen.totals.inside,6);
  assert.equal(frozen.totals.late,6);
  assert.equal(current.totals.inside,0);
  assert.equal(current.totals.returned,8);
  assert.equal(current.totals.early,2);
  assert.deepEqual(check.routes[0].entries.map(row => row.running),[4,0]);
  assert.equal(check.routes[0].returnedLate[0].delay,40);
  return { csv,current,frozen,check };
}
async function run(browser,mode) {
  const server=application(resolve('dist',mode));
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const clients=[];
  try {
    for (const mobile of [true,false,false,false,false]) clients.push(await instrument(browser,mobile));
    const [visitor,entry,ops,exit,other]=clients;
    await booking(visitor,base);
    await extraTeams(base);
    await admit(entry,base);
    await closure(ops,base);
    await visitor.step('住户核对关闭告知',async page => {
      await action(page,'刷新预约状态').click();
      await ready(page,7);
      await heading(page,'在途').waitFor();
      await page.getByText('步道暂缓开放。合成天气提示').waitFor();
    });
    await recoveredReturn(exit,base,mode === 'split');
    await plainRestore(other,base);
    await unconfirmedEntry(entry,base);
    await clash(exit,other,base);
    await visitor.step('重新打开原凭证',async page => {
      await page.reload();
      await ready(page,11);
      await heading(page,'已归还').waitFor();
    },true);
    const result=await finishAudit(ops,base);
    const profiles=await Promise.all(clients.map(client => client.finish()));
    for (const profile of profiles) {
      assert.deepEqual(profile.faults,[]);
      assert.ok(profile.coverage.length);
      assert.ok(profile.phases.every(row => !row.overflow));
    }
    return { result,profiles };
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await new Promise(resolve => server.close(resolve));
  }
}
function validateSplit(manifest,data) {
  const first=data.profiles[0].phases[0];
  const requested=new Set(first.scripts.rows.map(row => row.path));
  const sources=manifest.scripts.filter(row => requested.has(row.url)).flatMap(row => row.sources);
  assert.ok(sources.includes('web/book.js'));
  assert.ok(!sources.some(path => /\/(gate|control|journal|chart|notice|reconcile|recover|outbox)\.js$/.test(path)));
  assert.ok(data.profiles[0].phases[1].scripts.rows.some(row => row.path.includes('/notice-')));
  const trend=data.profiles[2].phases[1].scripts.rows;
  assert.ok(trend.some(row => row.path.includes('/chart-')));
  assert.ok(trend.some(row => row.path.includes('/pending-')));
  // The ordinary return desk loads the gate chunk but not the recovery chunk,
  // and its first operable todo stays under the 18 KiB script-body budget.
  const plain=data.profiles[4].phases.find(row => row.name === '无未确认事项直接重开归还台');
  assert.ok(plain.scripts.rows.some(row => row.path.includes('/gate-')),JSON.stringify(plain.scripts.rows));
  assert.ok(plain.scripts.bytes <= 18*1024,'普通待办脚本正文 '+plain.scripts.bytes);
  // Opening the unconfirmed entry records the real request and the lazy chunk.
  const restore=data.profiles[3].phases.find(row => row.name === '低速重开归还台并进入未确认事项');
  const calls=restore.requests.filter(row => row.path === '/api/operation');
  assert.deepEqual(calls.map(row => [row.method,row.status]),[['GET',200]],JSON.stringify(restore.requests));
  assert.ok(restore.scripts.rows.some(row => row.path.includes('/recover-')),JSON.stringify(restore.scripts.rows));
  const restoreBytes=restore.scripts.rows.filter(row => row.path.includes('/recover-'))
    .reduce((sum,row) => sum+row.bytes,0);
  assert.ok(restoreBytes <= 18*1024,'恢复脚本正文 '+restoreBytes);
  // The ordinary desk only reads its own todo endpoint.
  const plainCalls=plain.requests.map(row => row.path);
  assert.deepEqual(plainCalls,['/api/return'],JSON.stringify(plain.requests));
  return { plainScript:plain.scripts.bytes,restoreScript:restoreBytes,restoreApi:calls.length };
}
const browser=await chromium.launch({ args:['--no-sandbox','--disable-dev-shm-usage'] });
try {
  const manifest=JSON.parse(await readFile('dist/split/manifest.json','utf8'));
  const split=await run(browser,'split');
  const single=await run(browser,'single');
  assert.deepEqual(split.result,single.result);
  const evidence=validateSplit(manifest,split);
  const first=split.profiles[0].phases[0].scripts.bytes;
  const all=single.profiles[0].phases[0].scripts.bytes;
  assert.ok(first < all*.75);
  console.log(JSON.stringify({ chromium:browser.version(),coldScript:{ split:first,single:all },
    split:split.profiles,single:single.profiles,result:split.result,evidence },null,2));
} finally { await browser.close(); }
