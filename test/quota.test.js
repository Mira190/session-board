import test from 'node:test';
import assert from 'node:assert/strict';
import {capacity,claudeWindows} from '../src/quota.js';
import {agentEnv,connections} from '../src/connections.js';
import {rank} from '../src/workflow.js';
import {createHub} from '../src/hub.js';

const at=Date.parse('2026-12-12T06:00:00Z');
const response={local_command:'usage',subtype:'success',usage:{input_tokens:0,output_tokens:0},
  result:'Current week (all models): 31% used · day 2 of 7 · resets Dec 18, 11am (Australia/Sydney)\nCurrent week (Fable): 99% used · resets Dec 18, 11am (Australia/Sydney)\nCurrent session: 62.5% used · resets 6:30pm (Australia/Sydney)'};
const row={id:'claude',signedIn:true};
test('local Claude usage respects timezone, scope, rollover and reset expiry',()=>{
  const windows=claudeWindows(response,at);
  assert.equal(windows.length,3);
  assert.equal(windows[0].resets_at,Date.parse('2026-12-18T00:00Z'));
  assert.equal(windows[2].resets_at,at+5400000);
  const r=capacity({...row,windows},[],at);
  assert.equal(r.remaining,37.5);
  assert.equal(r.reset,at+5400000);
  assert.equal(capacity({...row,windows},[],r.reset).remaining,69);
  assert.equal(capacity({...row,windows},[],windows[0].resets_at).remaining,undefined);
  const precise=capacity({...row,windows},[{kind:'five_hour',used:83.21,resets_at:at+5300000}],at);
  assert.equal(precise.remaining,16.79);
  assert.equal(precise.windows.length,3);
  assert.equal(claudeWindows({...response,result:'Current session: 100% used · resets 5pm (Invalid/Zone)'},at)[0].used,100);
  assert.equal(claudeWindows({...response,result:'Current week (all models): 0% used · resets Jan 1, 12am (UTC)'},Date.parse('2026-12-30T00:00Z'))[0].resets_at,Date.parse('2027-01-01T00:00Z'));
  for(const change of [{local_command:'other'},{usage:{input_tokens:10,output_tokens:1}},{result:'Current session: 40% used · resets 5pm (Invalid/Zone)'}])
    assert.deepEqual(claudeWindows({...response,...change},at),[]);
});
test('Claude samples share a bounded cache only for the same login',async()=>{
  let account='a',n=0,time=at;
  const c=connections('local',{now:()=>time,run:async(bin,args)=>{
    if(args[0]==='auth')return {stdout:JSON.stringify({loggedIn:true,email:account,authMethod:'claude.ai'})};
    assert.ok(args.includes('--restricted') && args.at(-1)==='/usage');
    n++;
    return {stdout:JSON.stringify(response)};
  }});
  const read=()=>c.availability(['claude']);
  await Promise.all([read(),read()]);
  assert.equal(n,1);
  time+=61000;
  await read();
  account='b';
  await read();
  assert.equal(n,3);
});
test('dispatch protects reserve across multiple resets, ranks near resets and requires unknown consent',()=>{
  const a=capacity(row,[{kind:'primary',used:60,resets_at:at+60000},{kind:'secondary',used:40,resets_at:at+3000000}],at);
  const b={id:'codex',signedIn:true,remaining:43,reset:at+86400000};
  const opts={phase:'plan',reserve:5,unknown:[]};
  assert.equal(rank([a,b],opts,at)[0].id,'claude');
  assert.equal(rank([{...a,load:1},b],opts,at)[0].id,'codex');
  assert.equal(rank([a],{...opts,reserve:60},at)[0].reset,at+3000000);
  assert.equal(rank([row],opts,at)[0].reason,'unknown');
  assert.equal(rank([row],{...opts,unknown:['claude']},at)[0].reason,null);
});
test('parent desktop registration and board tokens do not leak into Codex',()=>{
  const env={CODEX_WINDOWS_REGISTERED_CORE:'stale',SESSION_BOARD_TOKEN:'private',CODEX_HOME:'home',CODEX_SANDBOX_NETWORK_DISABLED:'1'};
  assert.deepEqual(agentEnv('codex',env),{CODEX_HOME:'home',CODEX_SANDBOX_NETWORK_DISABLED:'1'});
  assert.equal(env.SESSION_BOARD_TOKEN,'private');
});
test('sensitive routes reject browser-origin status, forged vendor, cross-site and missing origin delivery',async t=>{
  const hub=createHub();
  t.after(()=>hub.close());
  const {port}=await hub.listen(0,'127.0.0.1');
  const origin='http://127.0.0.1:'+port;
  const post=(path,headers={})=>fetch(origin+path,{method:'POST',headers:{...headers,'content-type':'application/json'},body:'{}'});
  assert.equal((await post('/ingest/status',{origin})).status,403);
  assert.equal((await post('/ingest/status?agent=codex')).status,403);
  assert.equal((await post('/api/delivery')).status,403);
  assert.equal((await post('/api/delivery',{origin,'sec-fetch-site':'cross-site'})).status,403);
  assert.match((await fetch(origin)).headers.get('content-security-policy'),/frame-ancestors 'none'/);
});
