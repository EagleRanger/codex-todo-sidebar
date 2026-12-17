import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'sidebar-qa-'));
process.env.TODO_SIDEBAR_HOME=temp;
process.env.TODO_SIDEBAR_MODE='standalone';
process.env.CODEX_HOME=path.join(temp,'blank');
const entry=fileURLToPath(new URL('./sidebar.mjs',import.meta.url));
const child=spawn(process.execPath,[entry,'serve'],{windowsHide:true,stdio:['ignore','pipe','inherit']});
const exit=once(child,'exit');
try{
 const ready=await Promise.race([once(child.stdout,'data'),exit.then(()=>{throw Error('服务未能启动');}),new Promise((_,reject)=>setTimeout(()=>reject(Error('启动超时')),8000).unref())]);
 const url=new URL(ready[0].toString().trim()),origin=url.origin;
 const send=(p,key=url.hash.slice(1))=>fetch(origin+'/api',{method:'POST',headers:{origin,'Content-Type':'application/json','X-Panel':key},body:JSON.stringify(p)});
 assert.equal((await send({method:'state'},'wrong')).status,403);
 const threadId=JSON.parse(fs.readFileSync(path.join(temp,'standalone','profile.json'),'utf8')).workspace;
 const request=async(method,body={},project='local')=>(await send({method,threadId,project,body})).json();
 const state=async()=>{const r=await request('state');assert.ok(r.ok,r.error);return r.data;};
 let v=await state();assert.equal(v.items.length,0);
 const action=async change=>{const r=await request('action',{revision:v.revision,...change});assert.ok(r.ok,r.error);return r.data;};
 for(const [level,title] of [['本期目标','交付测试版'],['中期','检查功能'],['近期','核对原始任务']]){
   const prev=v.items.at(-1);v=await action({action:'create',title,kind:'task',roadmap:{board:'local',thread:threadId,level,parent:prev?.id,parentVersion:prev?.cardVersion}});
 }
 const c=v.items.at(-1);assert.equal(v.roadmap.next.id,c.id);
 const packet={id:c.id,cardVersion:c.cardVersion};
 v=await action({action:'important',...packet,important:true});
 assert.equal((await request('queue-card',packet)).ok,false);
 const fresh={id:c.id,cardVersion:v.items.at(-1).cardVersion};
 const receipt=await request('queue-card',fresh);
 assert.ok(receipt.ok,receipt.error);
 assert.equal((await request('queue-card',fresh)).data.duplicate,true);
 const transition=(op,reason)=>execFileSync(process.execPath,[entry,op,'--id',receipt.data.id,'--evidence',reason],{windowsHide:true});
 transition('start','已读取测试原卡');
 assert.equal((await request('queue-state',{},null)).data.items[0].displayStatus,'正在做');
 transition('done','临时清单检查通过');
 assert.equal((await request('queue-state',{},null)).data.items[0].displayStatus,'已做完');
 assert.equal((await state()).items.at(-1).status,'待办');
 v=await action({action:'create',title:'保留草稿',kind:'draft'});
 assert.equal(v.items.at(-1).kind,'draft');
 const overview=(await request('overview',{},null)).data;
 const created=await request('overview-action',{board:'work',action:'createWork',title:'项目列表',revision:overview.workRevision,targetThread:threadId},null);
 assert.ok(created.ok,created.error);
 assert.ok((await state()).items.some(i=>i.id.startsWith('work/')));
 assert.equal(fs.existsSync(process.env.CODEX_HOME),false);
 console.log('PASS: isolated storage, origin guard, goal, stage, task, stale version, queue, evidence, drafts, work links.');
}finally{
 if(child.exitCode===null){child.kill();await exit;}
 if(path.dirname(temp)===os.tmpdir()&&path.basename(temp).startsWith('sidebar-qa-'))fs.rmSync(temp,{recursive:true,force:true,maxRetries:4});
}