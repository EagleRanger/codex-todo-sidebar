'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID,createHash}=require('node:crypto');
const native=process.env.TODO_SIDEBAR_MODE==='desktop';
const codex=path.resolve(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'));
const base=path.resolve(process.env.TODO_SIDEBAR_HOME||path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share'),'CodexTodoSidebar'));
const root=path.join(base,native?'desktop-'+createHash('sha256').update(codex).digest('hex').slice(0,16):'standalone');
const pkg=path.resolve(__dirname,'../../..');
if(!path.relative(pkg,root).startsWith('..'+path.sep)&&!path.isAbsolute(path.relative(pkg,root)))throw Error('数据目录必须在 Skill 目录外。');
if(process.platform!=='win32')process.umask(0o077);
const runtime=path.join(root,'runtime');
fs.mkdirSync(runtime,{recursive:true});
const defaultFile=(p,text)=>{try{fs.writeFileSync(p,text,{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}};
const file=path.join(root,'profile.json');
defaultFile(file,JSON.stringify({format:1,workspace:randomUUID()},null,2));
const {format,workspace}=JSON.parse(fs.readFileSync(file,'utf8'));
if(format!==1||!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(workspace))throw Error('工作区登记损坏，请从备份恢复。');
const binding={allowedThreadIds:native?[]:[workspace],threadProjects:native?{}:{[workspace]:'local'},threadNames:{[workspace]:'个人清单'}};
const projects=[{id:'work',name:'工作'},...native?[]:[{id:'local',name:'个人清单',sourceThread:workspace}]];
for(const p of projects){
 p.board=path.join(root,'boards',p.id);p.nativeProjectId='local:'+p.id;
 const backlog=path.join(p.board,'backlog');
 for(const dir of ['tasks','drafts'])fs.mkdirSync(path.join(backlog,dir),{recursive:true});
 defaultFile(path.join(backlog,'config.yml'),'project_name: '+p.name+'\ndefault_status: 待办\n');
}
module.exports={native,codex,root,runtime,workspace,projects,binding};