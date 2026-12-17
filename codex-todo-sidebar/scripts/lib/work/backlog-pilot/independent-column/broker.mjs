// A narrowly scoped UI feature extension, not a model/menu/automation injector.
import fs from 'node:fs/promises';
import path from 'node:path';
import {homedir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createCdpClient} from './vendor/codex-model-picker/cdp-client.mjs';
import {fetchDevToolsTargets} from './vendor/codex-model-picker/devtools.mjs';
import {buildRendererSource,readSelectedId} from './renderer.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const profile=createRequire(import.meta.url)('../../../scripts/profile.cjs');
if(!profile.native)throw Error('桌面接入需要明确选择 desktop 模式。');
const backend=createRequire(import.meta.url)(path.resolve(root,'../light/server.cjs'));
const queue=createRequire(import.meta.url)(path.resolve(root,'../../../scripts/handoff_queue.cjs'));
const execution=createRequire(import.meta.url)('../light/execution.cjs');
const roadmap=createRequire(import.meta.url)('../light/roadmap.cjs');
const {createReader}=createRequire(import.meta.url)('../light/followups.cjs');
const schedule=createRequire(import.meta.url)('../light/schedule.cjs');
const {readSource}=createRequire(import.meta.url)('../light/reading.cjs');
const {createLog}=createRequire(import.meta.url)('../light/worklog.cjs');
const worklog=createLog(profile.runtime);

let reader,readFailure=false,sourceChanged=false,acceptChangeAt=0;
function captureFollowups(){
 try{
  reader??=createReader(backend,profile.runtime,undefined,worklog,()=>{sourceChanged=true;});
  return reader.sync().then(()=>{readFailure=!!backend.directory.problem;stopWatching?.refresh();}).catch(()=>{readFailure=true;});
 }catch{readFailure=true;}
}
const bindingName='__portableTodoBridge_'+process.pid;
function routeSnapshot(){
 const targets=backend.targets;
 return {targets,allowedThreadIds:targets.map(t=>t.id),
   threadProjects:Object.fromEntries(targets.map(t=>[t.id,t.board])),
   projectNames:Object.fromEntries(backend.projects.map(p=>[p.id,p.name]))};
}
function resolved(thread,project){
 const home=backend.resolveThreadBoard(thread);
 if(!home||home.id!==project)throw Error('当前对话归属发生变化，未读取或修改其他项目。');
 return home;
}
let publishedGeneration=-1;
const keeperPath=path.join(process.env.LOCALAPPDATA||homedir(),'CodexModelPicker/renderer-hook-keeper.json');
async function connection(){
  if(process.env.TODO_SIDEBAR_PORT)return {status:'attached',port:Number(process.env.TODO_SIDEBAR_PORT)};
  return JSON.parse(await fs.readFile(keeperPath,'utf8'));
}
const statePath=path.join(profile.runtime,'runtime.json');
const stopPath=path.join(profile.runtime,'stop.request');
const receipts=new Map();let running=true,entry=null,attachedAt=null;
let lastVisibleAt=null,lastFailure=null,healthWritten=0;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function publish(status,extra={}){
 if(extra.reason)lastFailure={at:new Date().toISOString(),message:String(extra.reason).slice(0,240)};
 const temp=statePath+'.'+process.pid+'.tmp';
 try{
  await fs.writeFile(temp,JSON.stringify({version:1,pid:process.pid,status,port:entry?.port||null,target:entry?.target.id||null,attachedAt,checkedAt:new Date().toISOString(),lastVisibleAt,lastFailure,recoveryCount,...extra},null,2));
  await fs.rename(temp,statePath);
 }finally{await fs.rm(temp,{force:true});}
}
function live(session,doc){
 return running&&entry===session&&session.accepting&&session.context===doc&&session.bound===doc;
}
const selectionExpression='('+readSelectedId.toString()+')()';
async function selectedThread(session,doc){
 if(!live(session,doc))return null;
 const result=await session.client.send('Runtime.evaluate',{
  expression:selectionExpression,...contextParams(doc),returnByValue:true
 },5000);
 const id=result.result?.value;
 return live(session,doc)&&typeof id==='string'?id.replace(/^local:/,''):null;
}
function checkLocalDestination(id){
 if(typeof id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)){
  throw Object.assign(Error('事项没有可定位的对应对话。'),{status:404});
 }
 let db,row;
 try{
  db=new DatabaseSync(path.join(process.env.CODEX_HOME||path.join(homedir(),'.codex'),'state_5.sqlite'),{readOnly:true,timeout:750});
  row=db.prepare('SELECT archived FROM threads WHERE id=?').get(id);
 }catch{
  throw Object.assign(Error('当前无法核对对话记录，请稍后再试。'),{status:503});
 }finally{db?.close();}
 if(!row)throw Object.assign(Error('本机找不到对应对话，可能已删除或在其他设备。'),{status:404});
 if(![0,1].includes(row.archived))throw Object.assign(Error('当前无法确认对应对话的归档状态。'),{status:503});
 return {threadId:id,archived:row.archived===1};
}
async function jump(packet,session,doc){
 const body=packet.body;
 if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.id!=='string'||
    typeof body.revision!=='string'||!/^[a-f0-9]{64}$/.test(body.revision)||
    Object.keys(body).some(k=>!['id','board','revision'].includes(k)))throw Error('请求格式无效。');
 if(await selectedThread(session,doc)!==packet.threadId)throw Error('所选对话已改变，请重新打开菜单。');
 const fromOverview=packet.project===null;
 if(fromOverview?typeof body.board!=='string'||!body.board:body.board!==undefined)throw Error('请求来源清单无效。');
 const home=fromOverview?null:resolved(packet.threadId,packet.project);
 const target=await backend.resolveJump(home,packet.threadId,{board:body.board,key:body.id,expectedRevision:body.revision});
 return checkLocalDestination(target);
}
async function handle(packet,session,doc){
 if(!packet||typeof packet!=='object'||Array.isArray(packet))throw Error('请求格式无效。');
 if(Object.keys(packet).some(k=>!['id','method','threadId','project','body'].includes(k)))throw Error('请求包含未支持字段。');
 if(typeof packet.threadId!=='string'||!packet.threadId)throw Error('所选对话无效。');
 if(!['state','detail','action','overview','overview-detail','overview-action','jump','queue-state','queue-card','read-source'].includes(packet.method))throw Error('请求方法无效。');
 if(packet.method==='read-source'){
  if(packet.project!==null||await selectedThread(session,doc)!==packet.threadId)throw Error('所选对话已变化。');
  try{
   const detail=await readSource(packet.body,worklog,backend.targets);
   if(await selectedThread(session,doc)!==packet.threadId)throw Error('changed');
   return detail;
  }catch{throw Error('当前无法读取这条原文。请打开来源聊天核对。');}
 }
 if(packet.method==='queue-state'){
  const {scope}=packet.body||{};
  if(packet.project!==null||Object.keys(packet.body||{}).some(k=>k!=='scope')||
     (scope!==undefined&&scope!=='chat')||
     await selectedThread(session,doc)!==packet.threadId)throw Error('所选对话已变化，请刷新。');
  const thread=packet.threadId;
  const p=backend.resolveThreadBoard(thread);
  const localTarget=p?{id:thread,board:p.id,title:p.name,automatic:true}:undefined;
  const items=p?await execution.forChat(queue,backend,thread):[];
  try{
    const context=queue.context(thread,worklog.turns(thread),backend.targets);
    const plan=schedule.buildSchedule(context);
    return {threadId:thread,localTarget,items:schedule.orderRows(context,items,plan),plan,readback:p?roadmap.receipt(p.id,thread):null};
  }catch{
   // Never promote raw receipts to tasks if schedule enrichment failed.
   const fallback=schedule.orderRows({thread,records:[],observed:{},names:new Map()},items,{});
   return {threadId:thread,localTarget,items:fallback,plan:{error:'暂时无法核对排班，保留原执行记录。'}};
  }
 }
 if(packet.method==='jump')return jump(packet,session,doc);
 if(packet.method==='overview'||packet.method==='overview-detail'||packet.method==='overview-action'){
  if(packet.project!==null||typeof packet.threadId!=='string'||!packet.threadId||await selectedThread(session,doc)!==packet.threadId)throw Error('所选对话已改变，请重新打开总待办。');
  const query=packet.body;
  if(packet.method==='overview-action'){
    if(query?.action==='createWork'&&query.targetThread&&query.targetThread!==packet.threadId)throw Error('所选对话已变化。');
    return backend.overviewAction(query);
  }
  if(!query||typeof query!=='object'||Array.isArray(query)||Object.keys(query).some(k=>!['board','id'].includes(k)))throw Error('请求格式无效。');
  if(packet.method==='overview'&&Object.keys(query).length===0){
   const view=await backend.overview();
   view.today=worklog.overview(backend.targets);
   return view;
  }
  if(packet.method==='overview-detail'&&typeof query.board==='string'&&typeof query.id==='string')return execution.detailWithReceipts(queue,await backend.overviewDetail(query.board,query.id),query.board);
  throw Error('请求格式无效。');
 }
 const project=resolved(packet.threadId,packet.project);
 if(await selectedThread(session,doc)!==packet.threadId)throw Error('所选对话已改变，请刷新；没有重放操作。');
 const body=packet.body||{};
 if(packet.method==='queue-card'){
  const card=await backend.threadDetail(project,packet.threadId,body.id);
  if(card.labels.some(v=>v==='本期目标'||v==='中期'||v.startsWith('上级-'))){
    const view=await backend.threadState(project,packet.threadId);
    const row=view.items.find(r=>r.id===card.id&&r.cardVersion===card.cardVersion&&r.directionOwner);
    if(!row)throw Error('原卡或负责对话已变化，先刷新核对。');
    roadmap.assertReady(view.items,row);
  }else roadmap.assertReady([],card);
  return queue.queueCard(project,packet.threadId,body);
 }
 if(packet.method==='state'){
  const result=await backend.threadState(project,packet.threadId);
  const status=reader?.status(packet.threadId);
  result.captureWarning=readFailure||status?.failed?'聊天记录暂不可读，仍可手动记下。':
    status?.review?.length?'有引用的原卡或归属已变化，请核对后重新引用。':'';
  return result;
 }
 if(packet.method==='detail'){
  return execution.detailWithReceipts(queue,await backend.threadDetail(project,packet.threadId,body.id),project.id);
 }
 if(Object.keys(body).some(k=>!['action','id','revision','kind','title','description','horizon','important','targetThread','steps','cardVersion','waitFor','nextAction','roadmap','included','workGroup','choice'].includes(k)))throw Error('修改包含未支持字段。');
 if(body.kind!==undefined&&!['task','draft'].includes(body.kind))throw Error('记录类型无效。');
 if(body.horizon!==undefined&&!['近期','远期','待排期'].includes(body.horizon))throw Error('安排无效。');
 if((body.important!==undefined||body.action==='important')&&(body.action!=='important'||typeof body.important!=='boolean'))throw Error('修改标记无效。');
 return backend.threadAction(project,packet.threadId,body);
}
function contextParams(doc){
 return doc.uniqueId?{uniqueContextId:doc.uniqueId}:{contextId:doc.id};
}
async function connect(target,port){
 const client=createCdpClient(target.webSocketDebuggerUrl,WebSocket,{openTimeoutMs:2500,requestTimeoutMs:2500});
 const session={client,target,port,context:null,bound:null,accepting:false};
 entry=session;
 client.on('Runtime.executionContextCreated',({context})=>{
  if(entry===session&&context.auxData?.isDefault&&context.origin==='app://-'&&context.auxData.frameId===session.frameId)session.context=context;
 });
 client.on('Runtime.executionContextDestroyed',({executionContextId,executionContextUniqueId})=>{
  if(session.context?.id===executionContextId&&(!executionContextUniqueId||session.context.uniqueId===executionContextUniqueId))session.context=null;
 });
 client.on('Runtime.executionContextsCleared',()=>{session.context=null;});
 client.on('Runtime.bindingCalled',event=>{
  const doc=session.bound;
  if(!doc||!live(session,doc)||event.name!==bindingName||event.executionContextId!==doc.id)return;
  let packet;
  try{
   if(Buffer.byteLength(event.payload)>32768)return;
   packet=JSON.parse(event.payload);
   if(typeof packet.id!=='string'||!/^[a-zA-Z0-9:_-]{1,96}$/.test(packet.id))return;
  }catch{return;}
  const key=packet.id;
  const prior=receipts.get(key);
  if(prior&&prior.installation!==session.installation)return;
  if(!prior){
   if(receipts.size>=256)receipts.delete(receipts.keys().next().value);
   const result=handle(packet,session,doc).then(data=>({ok:true,data})).catch(e=>({ok:false,error:e.status?e.message:['当前','所选','请求','记录','安排','修改','内容'].some(s=>e.message?.startsWith(s))?e.message:'操作未完成，请刷新核对，不要重复提交。'}));
   receipts.set(key,{installation:session.installation,result});
  }
  receipts.get(key).result.then(async result=>{
   if(packet.method==='read-source')receipts.delete(key);
   if(!live(session,doc))return;
   const expression='globalThis.__projectNotesReceiveV1?.('+JSON.stringify(packet.id)+','+JSON.stringify(result)+')';
   await client.send('Runtime.evaluate',{expression,...contextParams(doc),returnByValue:true},2500);
  }).catch(()=>{});
 });
 await client.opened;
 session.frameId=(await client.send('Page.getFrameTree')).frameTree?.frame?.id;
 if(!session.frameId)throw Error('无法确认主窗口框架。');
 await client.send('Runtime.enable');
 return session;
}
const readyProbe=`document.readyState==="complete" && Array.from(document.querySelectorAll('[class*="WorkspaceContent-"], main[data-app-shell-main-surface="default"] [data-app-shell-workspace-layout="split"][data-app-shell-right-panel-full-width="false"]')).some(node=>{
     if(node.closest('[data-app-shell-active-page="false"]'))return false;
     const rect=node.getBoundingClientRect();
     return rect.width>100&&rect.height>100;
   }) && performance.timeOrigin`;
async function readyDocument(session){
 const doc=session.context;
 if(!doc)return null;
 const result=await session.client.send('Runtime.evaluate',{expression:readyProbe,...contextParams(doc),returnByValue:true},2000);
 const stamp=result.result?.value;
 if(session.context!==doc||result.exceptionDetails||typeof stamp!=='number'||!Number.isFinite(stamp)||stamp<=0)return null;
 return {doc,key:[session.port,session.target.id,doc.uniqueId||'',stamp].join('/')};
}
const attempted=new Set();
let recoveryCount=0,confirmedKey=null;
const vacantProbe="typeof globalThis.__PROJECT_NOTES_COLUMN_V1__==='undefined' && !document.getElementById('project-notes-independent-column-v1')";
async function confirmedVacant(session,candidate){
 if(candidate.key!==confirmedKey||session.context!==candidate.doc)return false;
 const proof=await session.client.send('Runtime.evaluate',{expression:vacantProbe,...contextParams(candidate.doc),returnByValue:true},2000);
 return !proof.exceptionDetails&&proof.result?.value===true&&session.context===candidate.doc;
}
async function install(session,candidate,recovering,replaceExpired=false){
 if(await askedToStop()||session.context!==candidate.doc)return false;
 if(attempted.has(candidate.key)&&!(replaceExpired&&confirmedKey===candidate.key))return false;
 // Consume the previous success before sending anything: a lost reply cannot authorize another install.
 if(confirmedKey===candidate.key)confirmedKey=null;
 attempted.add(candidate.key); // An uncertain installation is never repeated on the same document.
 if(recovering)recentMounts.push(performance.now());
 session.accepting=false;session.installed=false;
 session.documentKey=candidate.key;
 const vacant=await session.client.send('Runtime.evaluate',{expression:vacantProbe,...contextParams(candidate.doc),returnByValue:true},2000);
 if(vacant.exceptionDetails||vacant.result?.value!==true)throw Error('原窗口已有待办栏，拒绝重复挂载。');
 session.installation=Symbol('panel installation');
 await session.client.send('Runtime.addBinding',{name:bindingName,executionContextId:candidate.doc.id});
 session.bound=candidate.doc;
 if(await askedToStop()||session.context!==candidate.doc)return false;
 session.accepting=true; // Initial reads can arrive before the install call returns.
 // Also check absence at the instant of installation so a reappearing panel is not replaced.
 backend.refreshTargets();
 const source=buildRendererSource({bindingName,...routeSnapshot(),leaseMs:32000,queueEnabled:true,preferNear:true});
 const expression='('+vacantProbe+') ? ('+source+') : null';
 const result=await session.client.send('Runtime.evaluate',{expression,...contextParams(candidate.doc),returnByValue:true},5000);
 if(result.exceptionDetails||result.result?.value?.mounted!==true)throw Error('待办栏未能挂载当前窗口布局。');
 if(session.context!==candidate.doc)return false;
 session.installed=true;confirmedKey=candidate.key;
 attachedAt=new Date().toISOString();
 if(result.result.value.visible===true)lastVisibleAt=attachedAt;
 if(recovering)recoveryCount++;
 await publish('attached');
 return true;
}
async function disconnect(cleanup=true){
 const old=entry;
 if(!old)return;
 entry=null;old.accepting=false;
 if(cleanup&&old.bound&&old.context===old.bound){
  try{await old.client.send('Runtime.evaluate',{expression:"(()=>{const live=globalThis.__PROJECT_NOTES_COLUMN_V1__;if(live&&JSON.parse(live.fingerprint).bindingName==="+JSON.stringify(bindingName)+")live.cleanup();})()",...contextParams(old.bound),returnByValue:true},1500);}catch{}
  try{await old.client.send('Runtime.removeBinding',{name:bindingName},1000);}catch{}
 }
 old.client.close();
}
async function currentTarget(){
 const keeper=await connection();
 if(keeper.status!=='attached'||!Number.isInteger(keeper.port))throw Error('当前没有可用的待办栏桌面连接。');
 const pages=(await fetchDevToolsTargets(keeper.port,{timeoutMs:1500})).filter(t=>t.type==='page'&&t.url==='app://-/index.html');
 if(pages.length!==1)throw Error('Codex 主窗口未出现或不是唯一目标。');
 const target=pages[0],socket=new URL(target.webSocketDebuggerUrl);
 if(socket.protocol!=='ws:'||!['127.0.0.1','localhost','[::1]'].includes(socket.hostname)||
    Number(socket.port)!==keeper.port||socket.pathname!=='/devtools/page/'+target.id)throw Error('主窗口连接身份不一致。');
 return {port:keeper.port,target};
}
async function askedToStop(){
 try{await fs.access(stopPath);return true;}catch{return !running;}
}
async function sleepUntilCheck(ms){
 const until=performance.now()+ms;
 do{if(await askedToStop())return;await delay(Math.min(250,Math.max(0,until-performance.now())));}while(performance.now()<until);
}
const recentMounts=[];
const stableMs=2000,windowMs=60000,quietMs=15000;
async function sameTarget(session){
 const current=await currentTarget();
 return current.port===session.port&&current.target.id===session.target.id;
}
async function keeperAlive(){
 try{
  const keeper=await connection();
  if(!Number.isInteger(keeper.pid)||keeper.pid<=0||keeper.status!=='attached')return false;
  process.kill(keeper.pid,0);
  return true;
 }catch{return false;}
}
async function firstMount(){
 let target,port;
 try{({target,port}=await currentTarget());}
 catch(e){if(await keeperAlive())return recover(e.message);throw e;}
 const session=await connect(target,port),deadline=performance.now()+3000;
 const firstContext=session.context;
 do{
  if(await askedToStop())return false;
  try{
   if(firstContext&&firstContext!==session.context)return recover('初次挂载前窗口已重建。');
   const candidate=await readyDocument(session);
   if(candidate){
    if(!await sameTarget(session))return recover('初次挂载前主窗口已更换。');
    if(await install(session,candidate,false))return true;
   }
  }catch(e){
   if(firstContext&&firstContext!==session.context)return recover('初次挂载期间窗口已重建。');
   throw e;
  }
  await sleepUntilCheck(300);
 }while(performance.now()<deadline);
 if(await keeperAlive())return recover('等待主窗口完成布局。');
 throw Error('当前聊天窗口尚未就绪，待办栏未挂载。');
}

// A unique, stable new document is required. Discovery and cooldown never install scripts.
async function recover(reason){
 if(entry)entry.accepting=false;
 await publish('recovering',{reason});
 let stableKey=null,stableSince=0,absentSince=null,cooling=false,retryMs=400,lastPhase='recovering';
 while(!await askedToStop()){
  await sleepUntilCheck(retryMs);
  if(await askedToStop())return false;
  let current;
  try{current=await currentTarget();}
  catch{
   stableKey=null;absentSince??=performance.now();
   if(performance.now()-absentSince>=windowMs){
     if(!await keeperAlive())throw Error('主窗口和原启动服务均不可用，等待下次启动。');
     if(lastPhase!=='waiting-window'){
       lastPhase='waiting-window';
       await publish(lastPhase,{reason:'等待唯一的主窗口重新就绪。'});
     }
     retryMs=10000;continue;
   }
   retryMs=Math.min(3000,retryMs*2);continue;
  }
  absentSince=null;
  try{
   if(!entry||entry.port!==current.port||entry.target.id!==current.target.id||!entry.context){
    await disconnect();stableKey=null;
    await connect(current.target,current.port);
   }
   let candidate=await readyDocument(entry);
   // A transient discovery failure may have left the old live panel completely intact.
   if(candidate&&entry.installed&&entry.bound===candidate.doc&&entry.documentKey===candidate.key){
    const lease=await entry.client.send('Runtime.evaluate',{expression:'globalThis.__PROJECT_NOTES_COLUMN_V1__?.renew?.()',...contextParams(candidate.doc),returnByValue:true},2000);
    if(lease.result?.value===true&&candidate.doc===entry.context&&running){
     entry.accepting=true;
     await publish('attached');return true;
    }
   }
   const replaceExpired=!!candidate&&attempted.has(candidate.key)&&await confirmedVacant(entry,candidate);
   if(!candidate||(attempted.has(candidate.key)&&!replaceExpired)){
    stableKey=null;retryMs=Math.min(3000,retryMs*2);continue;
   }
   const now=performance.now();
   while(recentMounts.length&&now-recentMounts[0]>=windowMs)recentMounts.shift();
   if(recentMounts.length>=2)cooling=true;
   if(stableKey!==candidate.key){stableKey=candidate.key;stableSince=now;}
   const phase=cooling?'cooldown':'recovering';
   if(phase!==lastPhase){await publish(phase,{reason});lastPhase=phase;}
   if(recentMounts.length>=2||now-stableSince<(cooling?quietMs:stableMs)){
    retryMs=cooling?2000:500;continue;
   }
   if(!await sameTarget(entry)){stableKey=null;continue;}
   if(replaceExpired&&entry.bound){
    // Rotate the connection so callbacks and writes accepted by the old instance stay retired.
    const key=candidate.key;
    await disconnect(false);
    await connect(current.target,current.port);
    candidate=await readyDocument(entry);
    if(!candidate||candidate.key!==key||!await confirmedVacant(entry,candidate)||!await sameTarget(entry)){
     stableKey=null;continue;
    }
   }
   if(await install(entry,candidate,true,replaceExpired))return true;
   stableKey=null;
  }catch{
   await disconnect(false);stableKey=null;retryMs=Math.min(3000,retryMs*2);
  }
 }
 return false;
}
process.once('SIGINT',()=>{running=false;});process.once('SIGTERM',()=>{running=false;});
let finalStatus='stopped',reason,stopWatching,workFile;
// SQLite data_version changes for a receiver replan as well as a ticket edit.
// Reuse the controller's existing loop. Never hold a read transaction between checks.
let planDb,lastPlanVersion,lastPlanRead=0;
function scheduleChanged(){
 const now=performance.now();
 if(now-lastPlanRead<1500)return false;
 lastPlanRead=now;
 try{
  planDb??=new DatabaseSync(queue.dbPath,{readOnly:true,timeout:100});
  const version=planDb.prepare('PRAGMA data_version').get().data_version;
  const changed=version!==lastPlanVersion;
  lastPlanVersion=version;
  return changed;
 }catch{
  planDb?.close();planDb=null;lastPlanVersion=undefined;
  return false;
 }
}
const changes=new Map();
try{
 await publish('checking');
 if(await firstMount()){
  if(process.env.TODO_CAPTURE==='yes')void captureFollowups();

  const changedCard=event=>changes.set(event.board+'/'+event.id,event);
  stopWatching=backend.watchCards(backend.projects,changedCard);
  try{workFile=backend.watchWorkFile(changedCard);workFile?.tick();}catch(e){console.warn('工作文本接入失败',e.message);}
  let nextHeartbeat=performance.now()+10000;
  while(!await askedToStop()){
   await delay(500);
   if(await askedToStop())break;
   try{
    if(entry.context!==entry.bound)throw Error('主窗口文档已重建。');
    const changed=scheduleChanged();
    const heartbeat=performance.now()>=nextHeartbeat;
    if(heartbeat){backend.refreshTargets();stopWatching?.refresh();}
    if(heartbeat||sourceChanged&&performance.now()>=acceptChangeAt){
      sourceChanged=false;acceptChangeAt=performance.now()+1200;
      if(process.env.TODO_CAPTURE==='yes')void captureFollowups();
    }
    if(!heartbeat&&!changes.size&&publishedGeneration===backend.directory.generation){
      if(changed&&live(entry,entry.bound)){
        await entry.client.send('Runtime.evaluate',{
          expression:'globalThis.__PROJECT_NOTES_COLUMN_V1__?.refreshSchedule?.()',
          ...contextParams(entry.bound),returnByValue:true
        },1500).catch(()=>{});
      }
      continue;
    }
    if(heartbeat){
      nextHeartbeat=performance.now()+10000;
      if(!await sameTarget(entry))throw Error('主窗口已更换。');
      workFile?.tick();

    }
    const batch=[...changes.values()];changes.clear();

    const generation=backend.directory.generation;
    const update=generation!==publishedGeneration?routeSnapshot():null;
    let queueVersion=null;
    try{queueVersion=queue.revision();}catch{}
    const doc=entry.bound;
    if(entry.context!==doc)throw Error('主窗口文档已重建。');
    const result=await entry.client.send('Runtime.evaluate',{
     expression:'globalThis.__PROJECT_NOTES_COLUMN_V1__?.renew?.('+JSON.stringify(batch)+','+JSON.stringify(queueVersion)+','+JSON.stringify(update)+')',
     ...contextParams(doc),returnByValue:true
    },2500);
    if(result.result?.value!==true)throw Error('待办栏连接已失效。');
    publishedGeneration=generation;
    if(performance.now()-healthWritten>=60000){
      const sample=await entry.client.send('Runtime.evaluate',{
        expression:'globalThis.__PROJECT_NOTES_COLUMN_V1__?.inspect?.().visible===true',
        ...contextParams(doc),returnByValue:true
      },2000).catch(()=>null);
      if(sample?.result?.value===true)lastVisibleAt=new Date().toISOString();
      healthWritten=performance.now();
      await publish('attached').catch(()=>{});
    }
   }catch(e){
    if(!await recover(e.message))break;
    nextHeartbeat=performance.now()+10000;
   }
  }
 }
}catch(e){finalStatus='suspended';reason=e.message;console.warn(reason);}
finally{
 planDb?.close();
 reader?.close();stopWatching?.();await workFile?.close();
 const lastTarget=entry?.target.id||null;
 await disconnect();
 await publish(finalStatus,{reason,lastTarget});
}
