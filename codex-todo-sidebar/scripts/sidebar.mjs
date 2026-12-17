#!/usr/bin/env node
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const pkg=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const [cmd='help',...args]=process.argv.slice(2);
const print=v=>console.log(JSON.stringify(v,null,2));
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const home=path.resolve(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'));
const value=name=>{const i=args.indexOf(name);return i<0?undefined:args[i+1];};
function ensureVersion(){if(+process.versions.node.split('.')[0]<24)throw Error('需要 Node.js 24 或更高版本。');}
function install(){
 const target=path.join(home,'skills','codex-todo-sidebar');
 if(path.resolve(pkg)===path.resolve(target))return print({installed:true,target});
 if(fs.existsSync(target))throw Error('目标目录已有安装，未覆盖。请先备份或移走旧版。');
 const files=fs.readdirSync(pkg,{recursive:true});
 for(const f of files)if(fs.lstatSync(path.join(pkg,f)).isSymbolicLink()||/(^|[\\/])(\.git|node_modules|\.env)([\\/]|$)/.test(f))throw Error('请使用干净的 Skill 目录。');
 fs.mkdirSync(path.dirname(target),{recursive:true});
 const temp=path.join(path.dirname(target),'.install-'+randomUUID());
 fs.cpSync(pkg,temp,{recursive:true,force:false,errorOnExist:true});
 const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 for(const f of files)if(fs.statSync(path.join(pkg,f)).isFile()&&digest(path.join(pkg,f))!==digest(path.join(temp,f)))throw Error('安装副本校验失败。');
 fs.renameSync(temp,target);
 print({installed:true,target});
}
async function main(){
 ensureVersion();
 if(cmd==='help')return console.log('doctor | install | serve | desktop [--port N] [--capture] | status | stop | list | add --title TEXT | queue | start --id ID --evidence TEXT | done --id ID --evidence TEXT | cancel --id ID --evidence TEXT | link-text --file PATH | unlink-text | plan | read-plan | weekly | self-test\nFor desktop commands add --desktop and, if needed, --thread UUID.');
 if(cmd==='install')return install();
 if(cmd==='doctor'){
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(':memory:');db.close();
  return print({version:'1.0.0',node:process.versions.node,sqlite:true,standalone:true,nativeIndex:fs.existsSync(path.join(home,'state_5.sqlite')),
    desktopConnectionFile:fs.existsSync(path.join(process.env.LOCALAPPDATA||os.homedir(),'CodexModelPicker','renderer-hook-keeper.json'))});
 }
 if(cmd==='self-test')return import('./self-test.mjs');
 process.env.TODO_SIDEBAR_MODE=cmd==='desktop'||args.includes('--desktop')?'desktop':'standalone';
 const {default:p}=await import('./lib/scripts/profile.cjs');
 const lock=path.join(p.runtime,'controller.json'),stop=path.join(p.runtime,'stop.request');
 const running=()=>{try{const x=read(lock);if(!Number.isInteger(x.pid)||x.pid<1)return false;process.kill(x.pid,0);return x.pid;}catch(e){return e.code==='EPERM'?'unknown':false;}};
 if(cmd==='status'){
  const f=path.join(p.runtime,'runtime.json');
  return print({data:p.root,mode:process.env.TODO_SIDEBAR_MODE,pid:running(),lastDesktopReceipt:p.native&&fs.existsSync(f)?read(f):null});
 }
 if(cmd==='stop'){
   if(!running())return print({stopped:true});
   fs.writeFileSync(stop,'stop');
   for(let i=0;i<50&&running();i++)await new Promise(r=>setTimeout(r,200));
   if(running())throw Error('停止回执未返回，请检查状态。');
   return print({stopped:true});
 }
 const {default:api}=await import('./lib/work/backlog-pilot/light/server.cjs');
 if(['desktop','serve'].includes(cmd)){
   if(running())throw Error('本模式已启动，请先检查 status。');
   if(cmd==='desktop'){
     if(api.directory.problem)throw api.directory.problem;
     if(args.includes('--port')&&(!/^\d+$/.test(value('--port'))||+value('--port')<1||+value('--port')>65535))throw Error('端口无效。');
     if(value('--port'))process.env.TODO_SIDEBAR_PORT=value('--port');else delete process.env.TODO_SIDEBAR_PORT;
     process.env.TODO_CAPTURE=args.includes('--capture')?'yes':'no';
   }
   const id=randomUUID();
   if(fs.existsSync(lock)){
    if(running())throw Error('已有实例。');
    fs.renameSync(lock,lock+'.stale-'+id);
   }
   fs.writeFileSync(lock,JSON.stringify({pid:process.pid,id}),{flag:'wx'});
   process.on('exit',()=>{try{if(read(lock).id===id)fs.unlinkSync(lock);}catch{}});
   fs.rmSync(stop,{force:true});
   if(cmd==='serve')return import('./lib/scripts/console.mjs');
   await import('./lib/work/backlog-pilot/independent-column/broker.mjs');
   const r=read(path.join(p.runtime,'runtime.json'));
   if(r.status==='suspended')throw Error(r.reason||'未接入桌面。');
   return;
 }
 const work=api.projects.find(b=>b.id==='work');
 if(['link-text','unlink-text'].includes(cmd)){
   if(running())throw Error('请先停止此模式的控制器再切换文本来源。');
   const config=path.join(work.board,'text-link.json');
   if(cmd==='unlink-text'){
    if(fs.existsSync(config))fs.renameSync(config,config+'.disabled-'+randomUUID());
    return print({linked:false,kept:true});
   }
   const file=path.resolve(value('--file')||'');
   if(path.extname(file).toLowerCase()!=='.txt'||!fs.statSync(file).isFile())throw Error('请选择一个既有的 UTF-8 文本文件。');
   const pin=path.join(work.board,'text-source.json');
   if(fs.existsSync(pin)&&read(pin).file!==file)throw Error('已有文本历史。请使用独立数据目录接入另一份文件，避免混合。');
   if(!fs.existsSync(pin))fs.writeFileSync(pin,JSON.stringify({file}),{flag:'wx'});
   fs.writeFileSync(config,JSON.stringify({file,groups:[]},null,2),{flag:'wx'});
   return print({linked:true,readOnly:true,applyOnStart:true});
 }
 const thread=p.native?(value('--thread')||process.env.CODEX_THREAD_ID):p.workspace;
 const {default:road}=await import('./lib/scripts/loop_roadmap.cjs');
 if(cmd==='weekly')return print(await road.weekly());
 const board=api.resolveThreadBoard(thread);
 if(!board)throw Error('当前没有唯一可用的本机对话。');
 if(cmd==='plan'||cmd==='read-plan'){
   const v=await road.load(thread);
   if(cmd==='read-plan'){
    if(p.native&&thread!==process.env.CODEX_THREAD_ID)throw Error('仅限当前负责对话登记读取。');
    road.remember(v,'resume');
   }
   return print({plan:v,receipt:road.readReceipt(board.id,thread)});
 }
 if(cmd==='list'||cmd==='add'){
   if(cmd==='add')await api.threadAction(board,thread,{action:'create',revision:api.revision(board),kind:'task',title:value('--title')});
   const state=await api.threadState(board,thread);
   return print(state.items.map(({id,title,status,cardVersion})=>({id,title,status,cardVersion})));
 }
 const {default:q}=await import('./lib/scripts/handoff_queue.cjs');
 if(cmd==='queue')return print(q.executionForPanel(thread));
 if(['start','done','cancel'].includes(cmd)){
   if(p.native&&thread!==process.env.CODEX_THREAD_ID)throw Error('请从原负责对话处理该执行单。');
   return print(await q.update(thread,cmd,value('--id'),value('--evidence')));
 }
 throw Error('未知命令，请运行 help。');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
