import http from 'node:http';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {buildRendererSource} from '../work/backlog-pilot/independent-column/renderer.mjs';
import profile from './profile.cjs';
import api from '../work/backlog-pilot/light/server.cjs';
import queue from './handoff_queue.cjs';
import execution from '../work/backlog-pilot/light/execution.cjs';
import schedule from '../work/backlog-pilot/light/schedule.cjs';
import roadmap from '../work/backlog-pilot/light/roadmap.cjs';

const thread=profile.workspace,home=api.resolveThreadBoard(thread);
if(profile.native||home?.id!=='local')throw Error('控制台仅使用独立工作区。');
const key=randomBytes(32).toString('hex');
const changes=new Map();
let seq=0,origin,host,source;
const changed=e=>{changes.set(e.board+'/'+e.id,{...e,seq:++seq});};
const stop=api.watchCards(api.projects,changed);
const watch=api.watchWorkFile(changed);watch?.tick();
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>待办侧栏 · 独立控制台</title><style>body{margin:0;background:#e6e9e8;color-scheme:light dark}main{width:min(100vw,480px);height:100dvh;display:flex;margin:auto}#frame{display:none}#hint{font:14px system-ui;text-align:center;padding:25px} @media(prefers-color-scheme:dark){body{background:#181919}}</style><div id="hint">请使用本次启动生成的本机链接。</div><main id="panel"><div id="frame"></div></main><script src="/client.js" defer></script></html>';
function client(){
 const token=location.hash.slice(1);
 if(!/^[a-f0-9]{64}$/.test(token))return;
 const call=async packet=>{
   const r=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json','X-Panel':token},body:JSON.stringify(packet)});
   if(!r.ok)throw Error('控制台连接已关闭或失效。');return r.json();
 };
 window.localPanel=data=>{
  const packet=JSON.parse(data);
  call(packet).then(result=>window.__projectNotesReceiveV1(packet.id,result)).catch(e=>window.__projectNotesReceiveV1(packet.id,{ok:false,error:e.message}));
 };
 call({method:'ready'}).then(async result=>{
   if(!result.ok)return;
   document.getElementById('hint').hidden=true;
   const panel=window.startPanel();
   if(panel?.mounted)await call({method:'mounted',width:panel.width,tabs:[...document.querySelector('#project-notes-independent-column-v1').shadowRoot.querySelectorAll('nav button')].map(n=>n.textContent.split(' ')[0])});
   if(!panel?.mounted)throw Error('无法打开待办面板。');
   let version=result.data;
   async function update(){
    try{
      const r=await call({method:'changes',since:version});if(!r.ok)throw Error('读取变化失败');
      if(r.data.seq!==version||r.data.queue!==window.lastQueue){
        window.__PROJECT_NOTES_COLUMN_V1__?.renew(r.data.batch,r.data.queue);
        version=r.data.seq;window.lastQueue=r.data.queue;
      }
    }catch(e){const h=document.getElementById('hint');h.textContent=e.message;h.hidden=false;return;}
    setTimeout(update,1500);
   }
   update();
 }).catch(e=>{document.getElementById('hint').textContent=e.message;});
}
async function run(p){
 const b=p.body||{};
 if(p.method==='ready')return seq;
 if(p.method==='mounted'){
   fs.writeFileSync(path.join(profile.runtime,'display.json'),JSON.stringify({pid:process.pid,at:new Date().toISOString(),width:Number(p.width),tabs:p.tabs}));
   return true;
 }
 if(p.method==='changes')return {seq,batch:[...changes.values()].filter(x=>x.seq>p.since),queue:queue.revision()};
 if(p.threadId!==thread)throw Error('工作区不匹配。');
 if(['state','detail','action','queue-card'].includes(p.method)&&p.project!==home.id)throw Error('清单不匹配。');
 switch(p.method){
 case 'state':return api.threadState(home,thread);
 case 'detail':return execution.detailWithReceipts(queue,await api.threadDetail(home,thread,b.id),home.id);
 case 'action':return api.threadAction(home,thread,b);
 case 'overview':return api.overview();
 case 'overview-detail':return execution.detailWithReceipts(queue,await api.overviewDetail(b.board,b.id),b.board);
 case 'overview-action':return api.overviewAction(b);
 case 'queue-card':return queue.queueCard(home,thread,b);
 case 'queue-state':{
  const ctx=queue.context(thread,[],api.targets),plan=schedule.buildSchedule(ctx);
  return {threadId:thread,plan,items:schedule.orderRows(ctx,await execution.forChat(queue,api,thread),plan),readback:roadmap.receipt(home.id,thread)};
 }
 default:throw Error('不支持此操作。');
 }
}
const server=http.createServer(async(req,res)=>{
 const reply=(status,data,mime='application/json; charset=utf-8')=>{
  res.writeHead(status,{'Content-Type':mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
  res.end(typeof data==='string'?data:JSON.stringify(data));
 };
 if(req.headers.host!==host)return reply(403,{});
 if(req.url==='/'&&req.method==='GET')return reply(200,html,'text/html; charset=utf-8');
 if(req.url==='/client.js'&&req.method==='GET')return reply(200,source,'text/javascript; charset=utf-8');
 if(req.method!=='POST'||req.url!=='/api'||req.headers.origin!==origin||req.headers['x-panel']!==key||req.headers['content-type']!=='application/json')return reply(403,{});
 try{
  const chunks=[];let n=0;
  for await(const c of req){n+=c.length;if(n>65536)return reply(413,{});chunks.push(c);}
  const p=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  reply(200,{ok:true,data:await run(p)});
 }catch(e){reply(200,{ok:false,error:e.status?e.message:'未完成，请重新读取原卡后核对。'});}
});
const stopFile=path.join(profile.runtime,'stop.request');
export const ready=new Promise((resolve,reject)=>{
server.once('error',reject);
server.listen(0,'127.0.0.1',()=>{
 host='127.0.0.1:'+server.address().port;origin='http://'+host;
 const render=buildRendererSource({bindingName:'localPanel',solo:{thread,origin},targets:api.targets,allowedThreadIds:[thread],threadProjects:{[thread]:home.id},projectNames:{local:home.name,work:'工作'},queueEnabled:true,preferNear:true});
 source='window.startPanel=()=>'+render+';\n('+client.toString()+')();';
 resolve(origin+'/#'+key);
});
});
const timer=setInterval(()=>{if(fs.existsSync(stopFile))close();else watch?.tick();},1500);
let closed=false;
export async function close(){if(closed)return;closed=true;clearInterval(timer);stop();server.close();server.closeAllConnections();await watch?.close();}
process.once('SIGINT',close);process.once('SIGTERM',close);
