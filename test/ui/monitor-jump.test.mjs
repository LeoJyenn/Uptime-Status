import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { build, transformSync } = require('../../frontend/node_modules/esbuild');
const mocks = {
  react: `export const createContext = value => ({Provider:'ContextProvider',value}); export const useContext = () => globalThis.__links ?? new Map(); export const useState = initial => globalThis.__hooks.useState(initial); export const useEffect = (fn,deps) => globalThis.__hooks.useEffect(fn,deps);`,
  'react/jsx-runtime': `export const Fragment='Fragment'; export const jsx=(type,props)=>({type,props}); export const jsxs=jsx;`,
  'use-intl': `export const useTranslations=()=> (key,args)=> key+':'+args.name;`,
  'lucide-react': `export const ArrowUpRight='ArrowUpRight';`,
  '../api/client': `export const requestJson=(...args)=>globalThis.__request(...args);`,
};
const built = await build({ stdin: { contents: `export * from './frontend/src/components/monitor/MonitorJumpLink'; export * from './frontend/src/components/monitor/monitor-jump-session'; export * from './frontend/src/auth/session-events'; export {authApi} from './frontend/src/auth/api';`, resolveDir: process.cwd(), loader:'ts' }, bundle:true, write:false, platform:'node', format:'esm', jsx:'automatic', tsconfig:'frontend/tsconfig.json', plugins:[{name:'jump-ui-fixtures',setup(b){
  b.onResolve({filter:/.*/},args=>Object.hasOwn(mocks,args.path)?{path:args.path,namespace:'fixture'}:null);
  b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:mocks[args.path]}));
}}] });
const ui=await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
const windowEvents = new EventTarget(), documentEvents = new EventTarget();
globalThis.window = windowEvents;
globalThis.document = documentEvents;
document.visibilityState='visible';
const timers=new Set(); window.setInterval=(fn,ms)=>{assert.equal(ms,50000);timers.add(fn);return fn;}; window.clearInterval=fn=>timers.delete(fn);
const storage=new Map(); globalThis.localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)};
if (!globalThis.CustomEvent) globalThis.CustomEvent=class extends Event{constructor(type,init){super(type);this.detail=init?.detail;}};
const response = value => ({ok:true,json:async()=>value});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const tick=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
const target='https://example.com/site';
const monitor={id:7,type:'http',name:'Example',url:'https://redacted.test/'};
const authorized=new Map([[7,target]]);
assert.equal(ui.monitorJumpHref({...monitor,jump_url:target},new Map()),null,'legacy private never trusts projected/display URL');
assert.equal(ui.monitorJumpHref({...monitor,jump_visibility:'private',jump_url:target},new Map()),null,'private raw URL is not public');
assert.equal(ui.monitorJumpHref({...monitor,jump_visibility:'public',jump_url:target},new Map()),target);
assert.equal(ui.monitorJumpHref(monitor,authorized),target);
assert.equal(ui.monitorJumpHref(monitor,new Map()),null,'redacted display URL is never fallback');
for(const [url,safe] of JSON.parse(readFileSync('shared/monitor-jump-cases.json','utf8'))){
  assert.equal(ui.monitorJumpHref({...monitor,jump_visibility:'public',jump_url:url},new Map())!==null,safe,JSON.stringify(url));
  assert.equal(ui.monitorJumpHref(monitor,new Map([[7,url]]))!==null,safe,'admin '+JSON.stringify(url));
}
for(const type of ['tcp','dns','tls','websocket','http_chain','push','agent','redis']) assert.equal(ui.monitorJumpHref({...monitor,type,jump_visibility:'public',jump_url:target},authorized),null,type);
globalThis.__links=authorized;
const anchor=ui.MonitorJumpLink({monitor});
assert.equal(anchor.type,'a');assert.equal(anchor.props.href,target);assert.equal(anchor.props.target,undefined);assert.equal(anchor.props.referrerPolicy,'no-referrer');assert.equal(anchor.props.rel,'noopener noreferrer');assert.match(anchor.props.className,/h-11 w-11/);assert.ok(anchor.props['aria-label']);let stopped=false;anchor.props.onClick({stopPropagation:()=>{stopped=true;}});assert.ok(stopped);
{
 let calls=[],published=[];
 const session=ui.createMonitorJumpSession(async(path,init)=>{calls.push([path,init]);return response({authenticated:false});},links=>published.push(links));
 await session.refresh();assert.deepEqual(calls.map(x=>x[0]),['/api/auth/session']);assert.equal(published.at(-1).size,0,'anonymous probe never asks admin endpoint');session.dispose();
}
{
 let calls=[],published=[];let fail=false;
 const session=ui.createMonitorJumpSession(async(path,init)=>{calls.push([path,init]);if(fail)throw Error('offline');return response(path.endsWith('/session')?{authenticated:true}:{links:[{id:7,jump_url:target},{id:8,jump_url:'https://a.test/?secret=1'}]});},links=>published.push(links));
 await session.refresh();assert.deepEqual([...published.at(-1)],[[7,target]]);assert.deepEqual(calls.map(x=>x[0]),['/api/auth/session','/api/monitors/jump-links']);assert.ok(calls.every(x=>x[1].cache==='no-store'&&x[1].credentials==='include'));
 fail=true;await session.refresh();assert.equal(published.at(-1).size,0,'failed revalidation clears authorized links');session.dispose();
}
{
 const pending=deferred();let published=[];let calls=0;
 const session=ui.createMonitorJumpSession(async path=>{calls++;return path.endsWith('/session')?response({authenticated:true}):pending.promise;},links=>published.push(links));
 const running=session.refresh();await tick();session.clear();pending.resolve(response({links:[{id:7,jump_url:target}]}));await running;assert.equal(published.at(-1).size,0,'in-flight response cannot undo logout');session.dispose();
}
console.log('monitor jump: permissions, URL safety, same-tab accessible anchors, anonymous/admin probes, failures and in-flight logout passed');

// Run the real provider function with controlled React hooks; retain child identity across toggles.
const states=[],deps=[],cleanups=[];let cursor=0,dirty=false,effects=[];
globalThis.__hooks={
 useState(initial){const i=cursor++;if(!(i in states))states[i]=typeof initial==='function'?initial():initial;return [states[i],value=>{states[i]=typeof value==='function'?value(states[i]):value;dirty=true;}];},
 useEffect(fn,next){const i=cursor++;if(!deps[i]||next.some((v,j)=>v!==deps[i][j]))effects.push(()=>{cleanups[i]?.();deps[i]=next;cleanups[i]=fn();});},
};
const child={type:'PersistentStatusPageShell',props:{mountCounter:1}};
const frames=[];
function renderProvider(enabled=true){let tree;do{dirty=false;cursor=0;effects=[];tree=ui.MonitorJumpProvider({enabled,children:child});frames.push(tree);}while(dirty);effects.forEach(fn=>fn());return tree;}
let calls=[];let pendingLinks=null;let authenticated=true;
globalThis.fetch=async(path,init)=>{calls.push([path,init]);return path.endsWith('/session')?response({authenticated}):pendingLinks?pendingLinks.promise:response({links:[{id:7,jump_url:target}]});};
ui.notifyAuthChanged();
let tree=renderProvider();assert.equal(tree.props.value.size,0,'initial pending private button hidden');await tick();tree=renderProvider();assert.equal(tree.props.value.get(7),target);
const providerType=tree.type;renderProvider(false);assert.equal(timers.size,0,'disabled provider stops polling');
// Logout in another tab while disabled: first enabled render must not reuse old map.
localStorage.setItem(ui.AUTH_SYNC_KEY,JSON.stringify({signedOut:true}));
const before=frames.length;tree=renderProvider(true);assert.equal(tree.props.value.size,0);assert.ok(frames.slice(before).every(frame=>frame.props.value.size===0),'even discarded first enabled render has no stale private links');
assert.ok(frames.every(frame=>frame.type===providerType&&frame.props.children===child),'stable provider ancestor and child identity preserve public shell mount');
const callsAfterDisabledLogout=calls.length;window.dispatchEvent(new Event('focus'));await tick();assert.equal(calls.length,callsAfterDisabledLogout,'signed-out latch blocks focus reauthorization after disabled lifecycle');
// Explicit successful sign-in releases the cross-tab latch.
globalThis.__request=async()=>({requiresTwoFactor:false,user:{id:'admin'}});await ui.authApi.login('admin','password');await tick();tree=renderProvider();assert.equal(tree.props.value.get(7),target);
// Start a revalidation with a deferred old-cookie response, then begin HTTP logout.
pendingLinks=deferred();window.dispatchEvent(new Event('focus'));await tick();
const pendingLogout=deferred();globalThis.__request=()=>pendingLogout.promise;
const logout=ui.authApi.logout();tree=renderProvider();assert.equal(tree.props.value.size,0,'logout immediately hides private links');
const callsAtLogout=calls.length;
window.dispatchEvent(new Event('focus'));for(const fn of timers)fn();await tick();assert.equal(calls.length,callsAtLogout,'pending HTTP logout cannot reauthorize through focus or timer');
pendingLinks.resolve(response({links:[{id:7,jump_url:target}]}));await tick();tree=renderProvider();assert.equal(tree.props.value.size,0,'old-cookie in-flight response cannot resurrect private links');
pendingLogout.resolve({ok:true});await logout;window.dispatchEvent(new Event('focus'));await tick();tree=renderProvider();assert.equal(tree.props.value.size,0,'final logout invalidation preserves empty state');assert.equal(ui.isAuthSignedOut(),true);
globalThis.__request=async()=>({requiresTwoFactor:true});await ui.authApi.login('admin','password');assert.equal(ui.isAuthSignedOut(),true,'uncompleted 2FA must not release logout latch');
pendingLinks=null;globalThis.__request=async()=>({requiresTwoFactor:false,user:{id:'admin'}});await ui.authApi.login('admin','password');await tick();tree=renderProvider();assert.equal(tree.props.value.get(7),target);
// Foreground expiry is noticed on the next shared 50-second refresh (10s deadline).
authenticated=false;for(const fn of timers)fn();await tick();tree=renderProvider();assert.equal(tree.props.value.size,0,'foreground session expiry removes private links');
assert.equal(timers.size,1,'only one provider poller, independent of card count');
for(const cleanup of cleanups)cleanup?.();assert.equal(timers.size,0);

// Top-level jump_visibility survives all type-specific normalization branches.
const formSource=readFileSync('frontend/src/admin/monitors/MonitorForm.tsx','utf8');
assert.match(formSource,/jump_visibility: 'private'/);assert.match(formSource,/jump_visibility: monitorJumpVisibility\(monitor\.jump_visibility\)/);
assert.match(formSource,/patch\('jump_visibility', monitorJumpVisibility/);
for(const locale of ['en-US','zh-CN','zh-TW','zh-HK','ja-JP','ko-KR','fr-FR','pt-BR','ru-RU']){
 const pub=JSON.parse(readFileSync(`frontend/src/locales/${locale}.json`,'utf8'));
 const admin=JSON.parse(readFileSync(`frontend/src/locales/admin/${locale}.json`,'utf8'));
 assert.ok(pub.node.openTarget.includes('{name}'));
 for(const key of ['jumpVisibility','jumpPrivate','jumpPublic','jumpVisibilityHint','jumpEligibilityHint'])assert.ok(admin.form[key],`${locale}.${key}`);
}
const cardSource=readFileSync('frontend/src/components/status-page/MonitorItems.tsx','utf8');
assert.equal((cardSource.match(/<MonitorJumpLink monitor=\{monitor\} \/>/g)||[]).length,2,'list and grid both expose the button');
assert.equal((cardSource.match(/absolute inset-0 z-10/g)||[]).length,2,'detail links remain sibling overlays rather than nested anchors');
console.log('monitor jump: stable provider lifecycle, first-render clearing, persistent/cross-tab logout latch, deferred HTTP logout/focus race, 2FA, 60s expiry and all locales passed');
