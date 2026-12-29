import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { migrationPlan } from '../../scripts/db/build-schema-bootstrap.mjs';
import { workerBundlePlugins } from '../helpers/bundle-worker.mjs';

const bundle = await build({ stdin: { contents: `import { api } from './backends/worker/src/api'; import { sourceVersion, scheduleAgentProbeJobs, pollAgentProbeJobs, submitAgentProbeResult, probeOptionsGuard } from './backends/worker/src/lib/agent/probes'; import { invalidateLive, invalidateConfig } from './backends/worker/src/lib/monitor/store'; export default { async fetch(request, env, ctx) { const url=new URL(request.url); if(url.pathname === '/__version') { const m=await env.DB.prepare('SELECT * FROM monitors WHERE id=?').bind(url.searchParams.get('id')).first(); return Response.json({ version:await sourceVersion(m,{type:'agent',agent_id:'fixture'}) }); } if(url.pathname === '/__queue') { const now=Math.floor(Date.now()/1000); const agent=await env.DB.prepare('SELECT * FROM agents WHERE id=?').bind('00000000-0000-4000-8000-000000000029').first(); const monitor=await env.DB.prepare('SELECT * FROM monitors WHERE id=?').bind(url.searchParams.get('id')).first(); const action=url.searchParams.get('action'); if(action==='schedule') { await scheduleAgentProbeJobs(env,[monitor],now); return Response.json({ok:true}); } if(action==='poll') return Response.json({jobs:await pollAgentProbeJobs(env,agent,now)}); if(action==='submit') return Response.json({outcome:await submitAgentProbeResult(env,agent,await request.json(),now)}); return Response.json({pg:probeOptionsGuard('postgres'),d1:probeOptionsGuard('d1')}); } if(url.pathname === '/__reset') { invalidateLive(); invalidateConfig(); return Response.json({ok:true}); } return api.fetch(request, env, ctx); } };`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'neutral', plugins: workerBundlePlugins() });
const mf = new Miniflare({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2025-01-01', compatibilityFlags: ['nodejs_compat'], bindings: { ADMIN_TOKEN: 'jump-fixture' }, d1Databases: { DB: 'jump' }, kvNamespaces: ['CONFIG'] });
try {
 const db = await mf.getD1Database('DB');
 for (const file of migrationPlan()) if(file.statements.length) await db.batch(file.statements.map(sql=>db.prepare(sql)));
 const request = async (path, method='GET', body, expected=200, admin=true) => {
  const response=await mf.dispatchFetch(`http://localhost${path}`,{method,headers:{...(admin?{authorization:'Bearer jump-fixture'}:{}),'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const data=await response.json();assert.equal(response.status,expected,`${method} ${path}: ${JSON.stringify(data)}`);return {data,response};
 };
 const create=async(type,target,extra={})=>{
  const {data}=await request('/api/monitors','POST',{name:'Jump',type,target,...extra},201);
  const {data:detail}=await request(`/api/monitors/${data.id}`);return detail.monitor;
 };
 const m=await create('http','https://example.com/private-path');
 const assertVisibility=async(visibility,hasURL)=>{
  for(const path of ['/api/public/status','/api/public/monitors',`/api/public/monitors/${m.num_id}`]) {
   const {data}=await request(path,'GET',undefined,200,false);const text=JSON.stringify(data);
   assert.ok(text.includes(`"jump_visibility":"${visibility}"`),path);assert.equal(text.includes('"jump_url":'),hasURL,path);
  }
 };
 assert.equal(m.jump_visibility,'private');assert.equal(m.jump_url,m.target);
 await assertVisibility('private',false);
 for(const jump_visibility of [null,true,1,'PUBLIC','',' public ',{},[]]) {
  for(const [path,method] of [['/api/monitors','POST'],[`/api/monitors/${m.id}`,'PUT']]) {
   const {data}=await request(path,method,{name:'Invalid',type:'http',target:'https://example.com',jump_visibility},400);assert.equal(data.error,'jump_visibility_invalid');
  }
 }
 // Exercise the first legacy edit as well as both visibility transitions without losing results.
 await db.prepare('UPDATE monitors SET options_json=? WHERE id=?').bind('{}',m.id).run();
 const live={st:1,ts:Math.floor(Date.now()/1000),v:42,msg:'fixture'};
 await db.prepare("INSERT INTO live_state(id,json,updated_at) VALUES('all',?,1) ON CONFLICT(id) DO UPDATE SET json=excluded.json").bind(JSON.stringify({[m.id]:live})).run();
 await request('/__reset');
 const version=(await request(`/__version?id=${m.id}`)).data.version;
 for(const input of [{name:'Legacy edit'},{jump_visibility:'public'},{jump_visibility:'private'},{jump_visibility:'public'},{options_json:{}}]) {
  await request(`/api/monitors/${m.id}`,'PUT',input);
  assert.deepEqual(JSON.parse((await db.prepare("SELECT json FROM live_state WHERE id='all'").first()).json)[m.id],live,'permission edit must retain live');
  assert.equal((await request(`/__version?id=${m.id}`)).data.version,version,'permission edit must retain probe identity');
 }
 await assertVisibility('public',true);
 assert.equal(JSON.parse((await db.prepare('SELECT options_json FROM monitors WHERE id=?').bind(m.id).first()).options_json).jump_visibility,'public');
 await request(`/api/monitors/${m.id}`,'PUT',{target:'https://example.com/changed'});
 assert.notEqual((await request(`/__version?id=${m.id}`)).data.version,version);
 assert.equal(JSON.parse((await db.prepare("SELECT json FROM live_state WHERE id='all'").first()).json)[m.id],undefined,'real target edits still invalidate live');
 await request(`/api/monitors/${m.id}`,'PUT',{jump_visibility:'private'});
 await assertVisibility('private',false);
 for(const target of ['https://user:secret@example.com/','https://example.com/?token=secret']) await create('http',target,{jump_visibility:'public'});
 await create('tcp','example.com:443',{jump_visibility:'public'});
 for(const path of ['/api/public/status','/api/public/monitors']) {
  const {data}=await request(path,'GET',undefined,200,false);const text=JSON.stringify(data);assert.ok(!text.includes('secret'));assert.ok(!text.includes('"jump_url":'));
 }
 await request('/api/monitors/jump-links','GET',undefined,401,false);
 const {data:map,response}=await request('/api/monitors/jump-links');
 assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.deepEqual(map,{links:[{id:m.num_id,jump_visibility:'private',jump_url:'https://example.com/changed'}]});
 const {data:admin}=await request('/api/overview');assert.equal(admin.monitors.find(row=>row.id===m.id).jump_visibility,'private');
 const now=Math.floor(Date.now()/1000);
 await db.prepare("INSERT INTO agents(id,name,token,created_at,updated_at) VALUES('00000000-0000-4000-8000-000000000029','Jump Agent','fixture-token',1,1)").run();
 await db.prepare('INSERT INTO machine_live(agent_id,reported_at,updated_at,report_interval_secs,probe_capabilities) VALUES(?,?,?,?,?)').bind('00000000-0000-4000-8000-000000000029',now,now,60,JSON.stringify(['probe_http'])).run();
 const queued=await create('http','https://example.com/queued',{options_json:{check_source:{type:'agent',agent_id:'00000000-0000-4000-8000-000000000029'}}});
 const q=(action,body)=>request(`/__queue?id=${queued.id}&action=${action}`,body===undefined?'GET':'POST',body);
 await q('schedule');
 await request(`/api/monitors/${queued.id}`,'PUT',{jump_visibility:'public'});
 let polled=(await q('poll')).data.jobs;
 assert.equal(polled.length,1,'pending job must lease after visibility toggle');
 assert.equal(polled[0].options.jump_visibility,undefined,'UI metadata must not reach agent');
 await request(`/api/monitors/${queued.id}`,'PUT',{jump_visibility:'private'});
 const sample=job=>({run_id:job.run_id,lease_token:job.lease_token,status:1,status_code:200,latency_ms:12,message:'ok',observed_at:Math.floor(Date.now()/1000)});
 assert.equal((await q('submit',sample(polled[0]))).data.outcome,'accepted','leased result must submit after visibility toggle');
 await db.prepare('DELETE FROM agent_probe_jobs WHERE monitor_id=?').bind(queued.id).run();
 await q('schedule');
 polled=(await q('poll')).data.jobs;assert.equal(polled.length,1);
 await request(`/api/monitors/${queued.id}`,'PUT',{options_json:{check_source:{type:'agent',agent_id:'00000000-0000-4000-8000-000000000029'},headers:{'X-Fixture':'changed'}}});
 assert.equal((await q('submit',sample(polled[0]))).data.outcome,'stale','real options edit must reject leased result');
 await db.prepare('DELETE FROM agent_probe_jobs WHERE monitor_id=?').bind(queued.id).run();
 await q('schedule');
 await request(`/api/monitors/${queued.id}`,'PUT',{options_json:{check_source:{type:'agent',agent_id:'00000000-0000-4000-8000-000000000029'},headers:{'X-Fixture':'changed-again'}}});
 assert.equal((await q('poll')).data.jobs.length,0,'real options edit must reject pending lease');
 const guards=(await q('guard')).data;
 assert.equal(guards.pg,"(m.options_json::jsonb - 'jump_visibility')=(agent_probe_jobs.options_json::jsonb - 'jump_visibility')");
 assert.equal(guards.d1,"json_remove(m.options_json,'$.jump_visibility')=json_remove(agent_probe_jobs.options_json,'$.jump_visibility')");
 console.log('PASS Worker D1 jump defaults, validation, persistence, public redaction, auth map, live/version preservation, pending lease/result permission toggles and real probe invalidation');
} finally {await mf.dispose();}
