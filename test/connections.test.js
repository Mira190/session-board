import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { connections, agy, deliveryEnv } from '../src/connections.js';
import { startAgent } from '../src/workspaces.js';
import { createHub } from '../src/hub.js';

test('capacity checks skip hooks without dropping the first provider from the authorization dialog', async () => {
  let probes = 0;
  const auth = connections('local', {
    run:async()=>({stdout:'{"loggedIn":true}'}),
    hookStatus:()=>({installed:true,missing:[]}),
    review:async()=>{ probes++; return {pending:11}; },
  });
  await auth.availability(['codex','claude']);
  assert.equal(probes,0);
  const rows = await auth.action({action:'list'});
  assert.equal(rows.find(row=>row.id==='codex').review.pending,11);
  assert.equal(probes,1);
});

test('connections only accept local same-origin JSON POSTs with known commands', async t => {
  const hub = createHub();
  const { port } = await hub.listen(0, '127.0.0.1');
  t.after(() => hub.close());
  const origin = 'http://127.0.0.1:' + port;
  const post = headers => fetch(origin + '/api/connections', { method:'POST', headers, body:JSON.stringify({ action:'login', id:'constructor' }) });
  const json = { 'content-type':'application/json' };
  assert.equal((await post(json)).status,403);
  assert.equal((await post({origin:'https://elsewhere.invalid', ...json})).status,403);
  assert.equal((await post({origin})).status,403);
  assert.equal((await post({origin,...json})).status,400);
});

test('login de-duplicates, never leaks output, quota filters identifying lines', async () => {
  let finish, calls = 0;
  const auth = connections('local', {
    login(bin,args,opts,cb) {
      assert.equal(bin,agy);
      assert.deepEqual(args,['login']);
      calls++;
      finish = cb;
      return { stdin:new PassThrough() };
    },
    run: async () => ({stdout:'account@site\nToken=secret\nGemini 80%\n'}),
  });
  const request = action => auth.action({ action, id:'agy' });
  assert.ok((await request('login')).pending);
  assert.ok((await request('login')).pending);
  assert.equal(calls,1);
  finish(Error('secret'));
  assert.equal((await request('poll')).failed,true);
  assert.equal((await request('usage')).usage,'Gemini 80%');
  await assert.rejects(request('trust'));
  await assert.rejects(request('arbitrary'));
});

test('autonomous Codex keeps the first verdict and cannot pass on stderr alone',async()=>{
  for(const message of ['', 'FAIL\n'+'x'.repeat(6000)+'PASS']){
    const launch=()=>{
      const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
      setImmediate(()=>{
        child.stderr.end('PASS');
        child.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:message}})+'\n');
        child.stdout.end('{"type":"turn.completed"}\n');
        child.emit('close',0);
      });
      return child;
    };
    const [ok,out]=await new Promise(resolve=>startAgent('codex','review','.',(ok,out)=>resolve([ok,out]),{auto:true,review:true},null,launch));
    assert.equal(ok,!!message);
    if(ok) assert.match(out,/^FAIL/);
  }
});

test('Claude autonomous mode accepts only native limit events, never text claiming a verdict or quota',async()=>{
  const samples=[];
  const launch=(_bin,args)=>{
    assert.ok(args.includes('--restricted') && args.includes('stream-json'));
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
    setImmediate(()=>{
      for(const event of [{type:'assistant',result:'PASS'},
        {type:'rate_limit_event',rate_limit_info:{unifiedWindows:{seven_day:{utilization:0.31,resetsAt:1797552000},five_hour:{utilization:-1,resetsAt:1}}}},
        {type:'result',subtype:'success',is_error:false,result:'FAIL'}]) child.stdout.write(JSON.stringify(event)+'\n');
      child.stdout.end();
      child.emit('close',0);
    });
    return child;
  };
  const result=await new Promise(resolve=>startAgent('claude','review','.',(ok,out)=>resolve([ok,out]),{auto:true,review:true,onUsage:w=>samples.push(w)},null,launch));
  assert.deepEqual(result,[true,'FAIL']);
  assert.deepEqual(samples,[{seven_day:{used_percentage:31,resets_at:1797552000}}]);
});

test('Antigravity stdin keeps prompts separate from flags and requires a successful result event', async () => {
  for (const status of ['SUCCESS','ERROR',null]) {
    const prompt = 'a\n--model other';
    const launch = (bin,args) => {
      assert.equal(bin,agy);
      assert.deepEqual(args,['--input-format','stream-json','--output-format','stream-json','--disable-slash-commands','--model','gemini']);
      const child = Object.assign(new EventEmitter(), {stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
      child.stdin.on('data', data => assert.deepEqual(JSON.parse(data), {event:'user',message:{content:prompt}}));
      setImmediate(() => {
        if (status) child.stdout.write(JSON.stringify({event:'result',result:{status,response:'done'}})+'\n');
        child.stdout.end();
        child.emit('close',0);
      });
      return child;
    };
    const ok = await new Promise(resolve => startAgent('agy', prompt, '.', resolve, {model:'gemini'}, null, launch));
    assert.equal(ok,status==='SUCCESS');
  }
});

test('checks that overlap share one run of the CLIs, and the next check runs them again', async () => {
  let runs = 0, release;
  const gate = new Promise(r => { release = r; });
  const auth = connections('local', {
    run:async()=>{ runs++; await gate; return {stdout:'{"loggedIn":true}'}; },
    hookStatus:()=>({installed:true,missing:[]}),
    review:async()=>({}),
  });
  const pending = [auth.availability(['codex','claude']), auth.availability(['codex','claude']), auth.availability(['codex'])];
  release();
  const [first, second] = await Promise.all(pending);
  assert.equal(runs, 2);
  first[0].remaining = 0;
  assert.equal(second[0].remaining, undefined);
  await auth.availability(['codex']);
  assert.equal(runs, 3);
});

test('delivery agents get only what their own CLI needs, not other tools\' secrets', () => {
  const env = { PATH:'/bin', HOME:'/home/me', LANG:'C', HTTPS_PROXY:'http://proxy', GH_TOKEN:'gh', GITHUB_TOKEN:'gh', NPM_TOKEN:'npm',
    SSH_AUTH_SOCK:'/agent', AWS_SECRET_ACCESS_KEY:'aws', ANTHROPIC_API_KEY:'anthropic', OPENAI_API_KEY:'openai', GEMINI_API_KEY:'gemini',
    CODEX_HOME:'/codex', CODEX_WINDOWS_REGISTERED_CORE:'stale', SESSION_BOARD_TOKEN:'board',
    SESSION_BOARD_AGENT_ENV:'MY_SETTING, SESSION_BOARD_TOKEN', MY_SETTING:'1' };
  const shared = { PATH:'/bin', HOME:'/home/me', LANG:'C', HTTPS_PROXY:'http://proxy', MY_SETTING:'1' };
  assert.deepEqual(deliveryEnv('claude', env), { ...shared, ANTHROPIC_API_KEY:'anthropic' });
  assert.deepEqual(deliveryEnv('codex', env), { ...shared, OPENAI_API_KEY:'openai', CODEX_HOME:'/codex' });
  assert.deepEqual(deliveryEnv('agy', env), { ...shared, GEMINI_API_KEY:'gemini' });
  // Claude on Bedrock signs in with AWS credentials, so only then do they go along.
  assert.equal(deliveryEnv('claude', { ...env, CLAUDE_CODE_USE_BEDROCK:'1' }).AWS_SECRET_ACCESS_KEY, 'aws');
  assert.equal(deliveryEnv('codex', { ...env, CLAUDE_CODE_USE_BEDROCK:'1' }).AWS_SECRET_ACCESS_KEY, undefined);
});

test('a delivery agent is started without the GitHub token in the board\'s environment', async t => {
  const saved = process.env.GH_TOKEN;
  process.env.GH_TOKEN = 'secret-for-test';
  t.after(() => { if (saved === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = saved; });
  let seen;
  const launch = (_bin, _args, opts) => {
    seen = opts.env;
    const child = Object.assign(new EventEmitter(), { stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough() });
    setImmediate(() => { child.stdout.end(); child.emit('close', 1, null); });
    return child;
  };
  await new Promise(resolve => startAgent('codex', 'go', '.', resolve, {}, null, launch));
  assert.equal(seen.GH_TOKEN, undefined);
  assert.ok(seen.PATH || seen.Path);
});
