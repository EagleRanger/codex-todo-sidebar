#!/usr/bin/env node
import {spawn} from 'node:child_process';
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

 const files=fs.readdirSync(pkg,{recursive:true});
 for(const f of files)if(fs.lstatSync(path.join(pkg,f)).isSymbolicLink()||/(^|[\\/])(\.git|node_modules|\.env)([\\/]|$)/.test(f))throw Error('请使用干净的 Skill 目录。');
 if(fs.existsSync(target)){
   const names=fs.readdirSync(target,{recursive:true}).sort();
   if(!fs.lstatSync(target).isSymbolicLink()&&JSON.stringify([...files].sort())===JSON.stringify(names)&&
     files.every(f=>{const dest=path.join(target,f),s=fs.lstatSync(dest);
      return !s.isSymbolicLink()&&(s.isDirectory()?fs.statSync(path.join(pkg,f)).isDirectory():fs.readFileSync(dest).equals(fs.readFileSync(path.join(pkg,f))));}))
     return print({installed:true,unchanged:true,target});
   throw Error('目标目录已有不同版本，未覆盖。请先停止旧版并备份原 Skill 目录。');
 }
 fs.mkdirSync(path.dirname(target),{recursive:true});
 const temp=path.join(path.dirname(target),'.install-'+randomUUID());
 fs.cpSync(pkg,temp,{recursive:true,force:false,errorOnExist:true});
 const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 for(const f of files)if(fs.statSync(path.join(pkg,f)).isFile()&&digest(path.join(pkg,f))!==digest(path.join(temp,f)))throw Error('安装副本校验失败。');
 fs.renameSync(temp,target);
 print({installed:true,target});
}
function edgeExe(){
 return [process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA].filter(Boolean)
  .map(d=>path.join(d,'Microsoft','Edge','Application','msedge.exe')).find(f=>fs.existsSync(f));
}
async function main(){
 ensureVersion();
 if(cmd==='help')return console.log('doctor | install | install-and-open | dock | serve | desktop --port N [--capture] | status | stop | list | add --title TEXT | queue | start --id ID --evidence TEXT | done --id ID --evidence TEXT | cancel --id ID --evidence TEXT | link-text --file PATH | unlink-text | plan | read-plan | weekly | self-test\nFor desktop commands add --desktop and, if needed, --thread UUID.');
 if(cmd==='install')return install();
 if(cmd==='install-and-open'){
   install();
   const entry=path.join(home,'skills','codex-todo-sidebar','scripts','sidebar.mjs');
   process.env.TODO_SIDEBAR_MODE='standalone';
   const {default:local}=await import('./lib/scripts/profile.cjs');
   function mounted(pid){
     try{
       const shown=read(path.join(local.runtime,'display.json')),position=read(path.join(local.runtime,'dock.json'));
       if(shown.pid!==pid||!position.visible||shown.tabs.length!==6)return false;
       process.kill(pid,0);return true;
     }catch{return false;}
   }
   const lock=path.join(local.runtime,'controller.json');
   if(fs.existsSync(lock)&&mounted(read(lock).pid))return print({alreadyRunning:true});
   const child=spawn(process.execPath,[entry,'dock'],{windowsHide:true,detached:true,stdio:['ignore','ignore','pipe']});
   let problem='';
   child.stderr.setEncoding('utf8').on('data',s=>{problem=(problem+s).slice(-550);});
   for(let i=0;i<230;i++){
     if(child.exitCode!==null)break;
     if(mounted(child.pid)){
        child.stderr.destroy();child.unref();
        return print({rightPanel:'ready',pid:child.pid});
     }
     await new Promise(resolve=>setTimeout(resolve,200));
   }
   child.stderr.destroy();child.unref();
   throw Error('安装已完成，靠右窗口未就绪。'+problem);
 }
 if(cmd==='doctor'){
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(':memory:');db.close();
  return print({version:'1.1.0',node:process.versions.node,sqlite:true,standalone:true,nativeIndex:fs.existsSync(path.join(home,'state_5.sqlite')),
    companion:!!edgeExe(),platform:process.platform});
 }
 if(cmd==='self-test')return import('./self-test.mjs');
 process.env.TODO_SIDEBAR_MODE=cmd==='desktop'||args.includes('--desktop')?'desktop':'standalone';
 const {default:p}=await import('./lib/scripts/profile.cjs');
 const lock=path.join(p.runtime,'controller.json'),stop=path.join(p.runtime,'stop.request');
 const running=()=>{try{const x=read(lock);if(!Number.isInteger(x.pid)||x.pid<1)return false;process.kill(x.pid,0);return x.pid;}catch(e){return e.code==='EPERM'?'unknown':false;}};
 if(cmd==='status'){
  const f=path.join(p.runtime,'runtime.json');
  const dock=path.join(p.runtime,'dock.json'),display=path.join(p.runtime,'display.json');
  const pid=running();
  const rightPanel=!!(pid&&fs.existsSync(dock)&&fs.existsSync(display)&&read(display).pid===pid&&read(dock).visible);
  return print({data:p.root,mode:rightPanel?'dock':process.env.TODO_SIDEBAR_MODE,pid,rightPanel,lastDesktopReceipt:p.native&&fs.existsSync(f)?read(f):null});
 }
 if(cmd==='stop'){
   if(!running())return print({stopped:true});
   fs.writeFileSync(stop,'stop');
   for(let i=0;i<50&&running();i++)await new Promise(r=>setTimeout(r,200));
   if(running())throw Error('停止回执未返回，请检查状态。');
   return print({stopped:true});
 }
 const {default:api}=await import('./lib/work/backlog-pilot/light/server.cjs');
 if(['desktop','serve','dock'].includes(cmd)){
   if(cmd==='dock'&&(p.native||process.platform!=='win32'||!edgeExe()))throw Error('靠右显示需要 Windows 和 Microsoft Edge。独立模式请用 serve。');
   if(running())throw Error('本模式已启动，请先检查 status。');
   if(cmd==='desktop'){
     if(api.directory.problem)throw api.directory.problem;
     if(!args.includes('--port')||(!/^\d+$/.test(value('--port'))||+value('--port')<1||+value('--port')>65535))throw Error('端口无效。');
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
   if(cmd==='serve'||cmd==='dock'){
     const service=await import('./lib/scripts/console.mjs');
     const url=await service.ready;
     if(cmd==='serve'){console.log(url);return;}
     const launcher=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
     const handle=path.join(p.runtime,'dock.json');
     fs.rmSync(handle,{force:true});
     const env={...process.env,TODO_CONTROLLER:String(process.pid),TODO_LINK:url,TODO_EDGE:edgeExe(),TODO_EDGE_PROFILE:path.join(p.runtime,'edge'),TODO_DOCK_STATUS:handle,TODO_STOP:stop,TODO_CS:path.join(pkg,'scripts','lib','scripts','RightPanel.cs')};
     const script="$ErrorActionPreference='Stop'; Add-Type -Path $env:TODO_CS; exit [RightPanel]::Run()";
     try{
       const code=await new Promise((resolve,reject)=>{
         const helper=spawn(launcher,['-NoLogo','-NonInteractive','-NoProfile','-Command',script],{windowsHide:true,stdio:['ignore','inherit','inherit'],env});
         helper.once('error',reject);helper.once('exit',resolve);
       });
       if(code!==0)throw Error(({11:'需要 64 位 Windows。',12:'未识别到唯一的可见 Codex 主窗口。请保留一个主窗口并取消最小化。',13:'未识别到独立待办窗口，请关闭旧待办窗口或使用 serve。',14:'暂时不能定位待办窗口。'})[code]||'待办窗口未能靠右显示。');
     }finally{await service.close();}
     return;
   }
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
