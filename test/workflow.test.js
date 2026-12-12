import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.js';
import { deliveryCenter } from '../src/delivery.js';
import { drive, rank, remoteCheck, jobEvidence } from '../src/workflow.js';
import { candidate, startAgent } from '../src/workspaces.js';
import { spawn } from 'node:child_process';
import { connections } from '../src/connections.js';

const rows = [{id:'codex',signedIn:true,remaining:80},{id:'claude',signedIn:true,remaining:65},{id:'agy',signedIn:true}];
const base = {phase:'plan',allowed:['codex','claude'],reserve:5,maxCalls:10,maxRepairs:2,calls:0,repairs:0,step:0,excluded:[],events:[],prompt:'goal'};
test('routing accounts for headroom, concurrency, consent, reserve and reviewer eligibility', async () => {
  const best = (pool,options={}) => rank(pool,{...base,...options}).find(x=>!x.reason)?.id;
  assert.equal(best(rows),'codex');
  const estimated = {budget:100, prices:{codex:80,claude:5}};
  assert.equal(best(rows,estimated),'claude');
  assert.equal(best(rows,{...estimated,estimate:96}),undefined);
  assert.equal(best([{...rows[0],load:2},rows[1]]),'claude');
  assert.equal(best(rows,{phase:'review',writer:'codex'}),'claude');
  assert.equal(best(rows,{phase:'plan',reserve:80}),undefined);
  assert.equal(best([rows[0],rows[2]],{phase:'build'}),'agy');
  assert.equal(best([{...rows[0],signedIn:false},rows[1],rows[2]],{phase:'review',writer:'claude'}),undefined);
  const auth=connections('host',{run: async ()=>({stdout:'5h 40% remaining\nWeekly remaining: 8%'})});
  assert.equal((await auth.availability(['agy']))[0].remaining,8);
});

function fixture(t, providers) {
  const cwd=mkdtempSync(join(tmpdir(),'sb-auto-'));
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
  git('init','-b','main');
  writeFileSync(join(cwd,'a.test.cjs'),"require('node:test')('answer',()=>require('node:assert').equal(require('./answer.cjs'),42))");
  git('add','.');
  git('-c','user.name=Tester','-c','user.email=board@example.org','commit','-m','initial');
  const store=new Store();
  t.after(()=>store.close());
  const center=deliveryCenter(store,()=>{},()=>true,Date.now,{
    availability:async ids=>rows.filter(r=>ids.includes(r.id)),
    dockerRuntime:async()=>{throw new Error('offline');},
    checkProvider:async()=>{},...providers,
  });
  const task=()=>center.action({action:'edit',title:'answer',criteria:'42',cwd,keys:[],deps:[]});
  const start=async (extra={})=>center.action({...await task(),action:'automate',sha:git('rev-parse','HEAD'),base:'main',prompt:'answer',trusted:true,
    allowed:['codex','claude'],runner:'local',localTrusted:true,maxCalls:10,maxRepairs:2,reserve:5,...extra});
  const control=(op,extra={})=>{
    const {tasks,runs}=center.snapshot();
    const r=runs[0];
    return center.action({...tasks.find(x=>x.id===r.task),action:'control',op,run:r.id,version:r.version,attempt:r.attempt,confirm:true,...extra});
  };
  return {start,center,control,cwd};
}
async function settled(center) {
  for(let i=0;i<1000;i++){
    const r=center.snapshot().runs[0];
    if(!['running','starting','pausing','stopping'].includes(r.status))return r;
    await new Promise(resolve=>setTimeout(resolve,30));
  }
  throw Error('Run did not settle');
}
test('isolated Git task: planner, provider crash, takeover, real failing Node test, repair, independent approval', async t=>{
  const seen=[];
  const {center,cwd,start,control}=fixture(t,{startAgent(agent,input,folder,done,r){
    seen.push([agent,r.phase]);
    assert.equal(r.model,agent==='codex'?'test-codex':'');
    if(r.phase==='plan') return done(true,'STEP: implement');
    const file=join(folder,'answer.cjs');
    if(r.phase==='build' && agent==='codex'){
      writeFileSync(file,'module.exports = 0');
      return done(false,'provider disconnected');
    }
    if(r.phase==='build'){
      assert.match(input,/provider disconnected/);
      assert.equal(readFileSync(file,'utf8'),'module.exports = 0');
      return done(true,'partial');
    }
    if(r.phase==='repair'){
      assert.match(input,/fail 1/);
      writeFileSync(file,'module.exports = 42');
      return done(true,'fixed');
    }
    assert.equal(r.review,true);
    assert.match(input,/diff --git a\/answer.cjs/);
    assert.match(input,/\+module.exports = 42/);
    assert.match(input,/# pass 1/);
    return done(true,'PASS\nchecked the test');
  }});
  await assert.rejects(start({localTrusted:false}),/Confirm local/);
  await assert.rejects(start({runner:'docker'}),/Start local Docker/);
  assert.equal(center.snapshot().runs.length,0);
  await assert.rejects(start({allowed:['codex','bad']}),/two providers/);
  await start({model:'test-codex'});
  const r=await settled(center);
  assert.equal(r.status,'exited',r.output+JSON.stringify(r.events.slice(-2)));
  assert.equal(r.phase,'ready');
  assert.equal(r.repairs,1);
  assert.equal(r.calls,5);
  assert.equal(r.verified.tree,(await candidate(r)).tree);
  assert.notEqual(r.writer,r.verified.reviewer);
  assert.deepEqual(seen.map(x=>x[1]),['plan','build','build','repair','review']);
  assert.deepEqual(r.events.filter(x=>x.phase==='test').map(x=>x.status),['failed','passed']);
  assert.equal(execFileSync('git',['status','--porcelain'],{cwd,encoding:'utf8'}),'');
  assert.equal(execFileSync('git',['diff','--cached','--stat'],{cwd:r.folder,encoding:'utf8'}),'');
  writeFileSync(join(r.folder,'answer.cjs'),'module.exports = 42;');
  const publish = operation => center.action({...center.snapshot().tasks.find(x=>x.id===r.task),action:'publication',run:r.id,operation});
  assert.equal((await publish()).matchesReview,false);
  await assert.rejects(publish('push'),/Revalidate/);
  await control('validate');
  const renewed=await settled(center);
  assert.equal(renewed.phase,'ready');
  assert.notEqual(renewed.verified.tree,r.verified.tree);
  assert.equal((await publish()).matchesReview,true);
});
test('Git CI repair pauses on reviewer reserve, resumes without rewriting and verifies the next commit',async t=>{
  let low=false, repairs=0, queries=0;
  const {center,cwd,start,control}=fixture(t,{
    availability:async()=>[rows[0],{...rows[1],remaining:low?3:65,reset:Date.now()+3600000}],
    startAgent(agent,input,folder,done,r){
      if (r.phase==='plan')return done(true,'STEP: implement');
      if (r.phase==='review')return done(true,'PASS');
      if (r.phase==='repair') {
        assert.match(input,/compatibility/);
        repairs++;
        low=true;
      }
      writeFileSync(join(folder,'answer.cjs'),repairs?'module.exports = 42;\n':'module.exports = 42');
      done(true,'done');
    },
    remoteCheck:async r=>{
      queries++;
      if(queries===2)assert.equal(r.ci.number,7);
      return {number:7,status:queries===1?'failing':'passing',output:'compatibility'};
    },
  });
  await start({waitForQuota:true});
  const initial=await settled(center);
  assert.equal(initial.phase,'ready');
  const git=(...args)=>execFileSync('git',args,{cwd:initial.folder,stdio:'pipe'});
  git('remote','add','origin','https://github.com/example/fixture.git');
  const commit=()=>{git('add','.');git('-c','user.name=Test','-c','user.email=test@localhost','commit','-m','fixture');};
  commit();
  await assert.rejects(control('ci',{expectedRepo:'example/fixture',expectedHead:'stale'}),/reviewed tree/);
  await control('ci');
  const paused=await settled(center);
  assert.equal(paused.phase,'review');
  assert.equal(paused.status,'paused');
  assert.equal(paused.wait.agent,'claude');
  assert.equal(paused.verified,null);
  low=false;
  await control('resume');
  const ready=await settled(center);
  assert.equal(ready.phase,'ready');
  assert.equal(ready.verified.reviewer,'claude');
  assert.equal(ready.calls,5);
  assert.equal(repairs,1);
  commit();
  await control('ci');
  const green=await settled(center);
  assert.equal(green.phase,'green');
  assert.notEqual(green.ci.head,paused.ci.head);
  assert.equal(green.calls,5);
  assert.equal(queries,2);
  assert.equal(execFileSync('git',['status','--porcelain'],{cwd,encoding:'utf8'}),'');
});

test('manual runs stop before takeover; pause and resume preserve work and prevent overlapping controls',async t=>{
  const seen=[];
  const {start,center,control}=fixture(t,{startAgent(agent,input,folder,done){
    seen.push([agent,input,folder]);
    return ()=>done(false,'interrupted');
  }});
  await start({action:'launch',agent:'codex'});
  await assert.rejects(control('resume'),/Review current run/);
  await control('pause');
  assert.equal((await settled(center)).status,'paused');
  await control('resume');
  await assert.rejects(control('stop',{attempt:1}),/no longer active/);
  await control('stop');
  assert.equal((await settled(center)).status,'cancelled');
  await control('takeover',{agent:'claude',prompt:'finish'});
  await control('stop');
  assert.deepEqual(seen.map(x=>x[0]),['codex','codex','claude']);
  assert.equal(new Set(seen.map(x=>x[2])).size,1);
  execFileSync('git',['checkout','-b','unrelated'],{cwd:seen[0][2],stdio:'ignore'});
  await assert.rejects(control('resume'),/branch changed/);
});

test('native cancellation waits for the child to actually close',async()=>{
  const outcome=await new Promise(resolve=>{
    const cancel=startAgent('claude','test',process.cwd(),ok=>resolve(ok),{},null,
      (_cmd,_args,opts)=>spawn(process.execPath,['-e','setTimeout(()=>{},20000)'],opts));
    setTimeout(cancel,250);
  });
  assert.equal(outcome,false);
});

test('GitHub CI refuses other heads, forks and empty rollups',async()=>{
  const run={ci:{head:'ref',repo:'test/repo'},base:'main',name:'session-board/id',folder:'.'};
  const query=patch=>remoteCheck(run,async(cmd,args)=>{
    assert.equal(cmd,'gh');
    assert.equal(args[2],run.name);
    return {stdout:JSON.stringify({headRefName:run.name,baseRefName:'main',state:'OPEN',headRefOid:'ref',isCrossRepository:false,number:32,...patch})};
  });
  await assert.rejects(query({headRefOid:'changed'}),/changed/);
  await assert.rejects(query({isCrossRepository:true}),/changed/);
  assert.equal((await query({})).status,'pending');
  assert.equal((await query({statusCheckRollup:[{name:'test',status:'COMPLETED',conclusion:'FAILURE'}]})).status,'failing');
  const roll=(...values)=>query({statusCheckRollup:values.map(conclusion=>({conclusion,status:'COMPLETED'}))}).then(r=>r.status);
  assert.equal(await roll('SUCCESS','SKIPPED','NEUTRAL'),'passing');
  assert.equal(await roll('SUCCESS','CANCELLED'),'blocked');
  assert.equal(await roll('SKIPPED'),'blocked');
  assert.equal(await roll('FAILURE','CANCELLED'),'failing');
  assert.equal(await roll('SUCCESS','FUTURE_STATUS'),'pending');
});

const simulation = overrides=>({guard(){},save(){}, now:Date.now, pool:async()=>rows.slice(0,2),
  check:async()=>({changes:'a',tree:'t',head:'h'}), ...overrides});
test('CI job diagnostics are bounded, redacted and limited to the matching GitHub repository and SHA',async()=>{
  const run={ci:{repo:'org/repo',head:'h'}};
  let sha='other',logs=0;
  const gh=async(cmd,args)=>{
    if(args[0]==='api')return {stdout:JSON.stringify({head_sha:sha,run_id:10,id:12,conclusion:'failure',steps:[{conclusion:'failure',name:'Node tests'}]})};
    logs++;
    return {stdout:'private dump\nnot ok 1 - test failed\nerror: token=sensitive\nlocation: test/a.js:5'};
  };
  const check={detailsUrl:'https://github.com/org/repo/actions/runs/10/job/12'};
  assert.equal(await jobEvidence(run,{detailsUrl:check.detailsUrl.replace('org','other')},()=>assert.fail()),'');
  assert.equal(await jobEvidence(run,check,gh),'');
  assert.equal(logs,0);
  sha='h';
  const evidence=await jobEvidence(run,check,gh);
  assert.match(evidence,/Node tests\nnot ok/);
  assert.match(evidence,/test\/a.js/);
  assert.doesNotMatch(evidence,/private|sensitive/);
});

test('waits only to a known reset, rechecks capacity and rejects drift without charging',async()=>{
  const make=()=>({...structuredClone(base),phase:'review',writer:'codex',tested:'t',waitForQuota:true});
  let time=1000,tree='t',reads=0;
  const ctx=simulation({now:()=>time,delay:async ms=>{time+=ms;},check:async()=>({tree,head:'h'}),
    pool:async()=>{reads++;return [rows[0],{...rows[1],remaining:time<6000?0:60,reset:6000}]},
    invoke:async()=>({ok:true,output:'PASS'})});
  const r=make();
  await drive(r,ctx);
  assert.equal(r.phase,'ready');
  assert.equal(reads,2);
  assert.equal(r.calls,1);
  assert.equal(r.events[0].status,'waiting');
  time=1000;
  const changed=make();
  await assert.rejects(drive(changed,{...ctx,delay:async()=>{tree='changed';}}),/Files changed/);
  assert.equal(changed.calls,0);
});

test('GitHub retries network errors but never spends repair calls on cancellation or local drift',async()=>{
  const make=()=>({...structuredClone(base),phase:'ci',verified:{tree:'t'},ci:{head:'h',polls:0}});
  const waits=[];
  let n=0;
  const run=make();
  await assert.rejects(drive(run,simulation({delay:async ms=>waits.push(ms),remoteCheck:async()=>{
    if(n++<2)throw Error('HTTP 502');
    return {status:'blocked',number:1,output:'cancelled'};
  }})),/needs attention/);
  assert.deepEqual(waits,[2000,4000]);
  assert.equal(run.repairs,0);
  let tree='t';
  await assert.rejects(drive(make(),simulation({check:async()=>({tree,head:'h'}),remoteCheck:async()=>{
    tree='changed';return {status:'failing',output:'test'};
  }})),/candidate changed/);
});

test('a later build step must change its own baseline, reserving the final review call and fee',async()=>{
  const r={...structuredClone(base),phase:'build',step:1,plan:['first','second']};
  await assert.rejects(drive(r,simulation({invoke:async()=>({ok:true,output:'done'})})),/No eligible/);
  assert.equal(r.calls,2);
  assert.ok(r.events.some(e=>e.detail.includes('No implementation changes')));
  await assert.rejects(drive({...r,maxCalls:3},simulation()),/call limit/);
  const options={phase:'repair',budget:100,estimate:40,prices:{codex:40,claude:30},reserve:0};
  assert.ok(rank(rows.slice(0,2),options).every(x=>x.reason==='reviewer'));
});
test('no edits and blocked reviews trigger failover without inventing a repair',async()=>{
  for(const phase of ['build','review']){
    const r={...structuredClone(base),phase,plan:['implement'],tested:'t',writer:'claude'};
    await assert.rejects(drive(r,simulation({
      check:async()=>({changes:'',tree:'t',head:'h'}),
      invoke:async()=>({ok:true,output:phase==='review'?'BLOCKED\nNo access':'Done'}),
    })),/No eligible/);
    assert.equal(r.repairs,0);
    assert.equal(r.calls,phase==='review'?1:2);
    assert.equal(r.events.at(-1).status,'failed');
  }
});
test('review fails closed on drift, unknown evidence, repeated failures and exhausted budgets',async()=>{
  const run=()=>structuredClone(base);
  await assert.rejects(drive({...run(),phase:'test'},simulation({test:async()=>({status:'unknown'})})),/No passing/);
  await assert.rejects(drive({...run(),phase:'test',maxRepairs:0},simulation({test:async()=>({status:'failed'})})),/Repair limit/);
  await assert.rejects(drive({...run(),calls:10},simulation()),/call limit/);
  await assert.rejects(drive({...run(),budget:50,estimate:49,prices:{codex:2,claude:10}},simulation()),/budget/);
  let n=0;
  await assert.rejects(drive({...run(),phase:'review',tested:'t',writer:'codex'},simulation({
    check:async()=>({tree:n++?'other':'t'}),invoke:async()=>({ok:true,output:'PASS'}),
  })),/Unexpected/);
  const r=run();
  await assert.rejects(drive(r,simulation({invoke:async()=>({ok:false,output:'quota'})})),/No eligible/);
  assert.equal(r.calls,2);
});
test('CI binds to an exact head and retries a failed check through tests and another reviewer',async()=>{
  const run=()=>({...structuredClone(base),phase:'ci',verified:{tree:'t'},ci:{head:'h'}});
  await assert.rejects(drive({...run(),ci:{head:'other'}},simulation()),/candidate changed/);
  const green=run();
  await drive(green,simulation({remoteCheck:async()=>({status:'passing'})}));
  assert.equal(green.phase,'green');
  const r=run();
  let tree='t';
  await drive(r,simulation({remoteCheck:async()=>({status:'failing',output:'lint error'}),
    check:async()=>({tree,head:'h',changes:'diff'}),test:async()=>({status:'passed'}),
    invoke:async prompt=>{
      if(r.phase==='repair'){assert.match(prompt,/lint error/);tree='fixed';}
      return {ok:true,output:'PASS'};
    },
  }));
  assert.equal(r.phase,'ready');
  assert.equal(r.verified.tree,'fixed');
  assert.equal(r.repairs,1);
});
