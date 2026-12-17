'use strict';
// The native thread index supplies identity. Names are for display only.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {binding,native,root}=require('../../../scripts/profile.cjs');
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const origins=new Set(['Codex Desktop','codex_work_desktop']);
const ordinary=new Set(['user','agent_created_thread','agent_forked_thread',null]);
const error=(message,status=409)=>Object.assign(Error(message),{status});
const nativeHome=()=>path.resolve(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'));
function ordinaryRow(row,home){
  if(!uuid.test(row.id)||row.source!=='vscode'||!origins.has(row.originator)||!ordinary.has(row.thread_source)||
     row.agent_role||row.agent_nickname||row.agent_path||(row.attached_thread_parent_id&&row.thread_source!=='user')||row.child||
     row.history_mode!=='paginated'||typeof row.rollout_path!=='string')return false;
  const file=path.resolve(row.rollout_path.replace(/^\\\\\?\\/,'')),sessions=path.join(home,'sessions');
  const relative=path.relative(sessions,file);
  if(!relative||relative.startsWith('..')||path.isAbsolute(relative)||!path.basename(file).endsWith('-'+row.id+'.jsonl'))return false;
  return true;
}
function catalog(registered,explicit,config){
  const enabled=native;
  const targets=explicit.map(t=>({...t})),projects=[...registered];
  const fixed=new Map(explicit.map(t=>[t.id,t])),base=path.join(root,'boards');
  let generation=0,last='',problem=null,active=new Map();
  const dbFile=()=>path.join(nativeHome(),'state_5.sqlite');
  const query=sql=>'SELECT id,archived,name,title,source,thread_source,agent_role,agent_nickname,agent_path,originator,history_mode,attached_thread_parent_id,rollout_path,created_at_ms,'+
    ' EXISTS (SELECT 1 FROM thread_spawn_edges WHERE child_thread_id=threads.id) child FROM threads WHERE '+sql;
  function read(fn){
    let db;
    try{db=new DatabaseSync(dbFile(),{readOnly:true,timeout:300});return fn(db);}
    catch(e){if(e.status)throw e;throw error('本机对话状态暂不可读，暂停接入，原清单保留。',503);}
    finally{db?.close();}
  }
  function resolve(row){
    if(!row||row.archived!==0)return null;
    const id=row.id,t=fixed.get(id);
    if(t){
      const found=registered.filter(b=>b.id===t.board);
      if(found.length!==1||binding.projectNativeIds?.[t.board]!==found[0].nativeProjectId)
        throw error('原清单与登记的项目身份不一致，已暂停此对话。');
      return found[0];
    }
    if(!enabled||!ordinaryRow(row,nativeHome()))return null;
    const key='thread-'+id;
    const name=String(row.name||row.title||'本地对话').replace(/[\r\n\0]/gu,' ').trim().slice(0,90)||'本地对话';
    const board=path.join(base,key);
    if(registered.some(b=>b.id===key||path.resolve(b.board)===board))throw error('对话清单归属冲突，请核原映射。');
    return {id:key,board,name,sourceThread:id,nativeProjectId:'local:'+id,automatic:true};
  }
  function refreshTargets(){
    if(!enabled)return false;
    let rows;
    try{
      rows=read(db=>db.prepare(query("archived=0 AND source='vscode' ORDER BY id")).all());
    }catch(e){problem=e;return false;}
    const next=[],newProjects=[],routes=new Map();
    for(const row of rows){
      if(fixed.has(row.id))continue;
      let p;
      try{p=resolve(row);}catch{continue;}
      if(!p)continue;
      const existing=active.get(row.id);
      if(existing&&existing.name===p.name)p=existing;
      routes.set(row.id,p);
      newProjects.push(p);next.push({id:row.id,board:p.id,title:p.name,automatic:true});
    }
    const names=new Map(rows.map(r=>[r.id,typeof r.name==='string'&&r.name.trim()]));
    const original=explicit.map(t=>({...t,title:names.get(t.id)||t.title}));
    const signature=JSON.stringify([...original,...next]);
    problem=null;
    if(signature===last)return false;
    active=routes;last=signature;generation++;
    projects.splice(registered.length,projects.length,...newProjects);
    targets.splice(0,targets.length,...original,...next);
    return true;
  }
  function resolveThreadBoard(raw){
    if(typeof raw!=='string')return null;
    const id=raw.replace(/^local:/,'');
    if(!uuid.test(id))return null;
    if(!enabled)return registered.find(p=>p.id===fixed.get(id)?.board)||null;
    const p=read(db=>{
      const rows=db.prepare(query('id=?')).all(id);
      if(rows.length>1)throw error('本机对话身份不唯一，已暂停接入。');
      return resolve(rows[0]);
    });
    if(!fixed.has(id)&&(p?.name!==active.get(id)?.name||problem))refreshTargets();
    if(!p?.automatic)return p;
    return active.get(id)?.id===p.id?active.get(id):null;
  }
  function check(board,thread){
    if(!board.automatic)return;
    if(board.sourceThread!==thread||resolveThreadBoard(thread)?.id!==board.id)
      throw error('对话已归档或身份已变化，未写入其他清单。');
  }
  function ensure(board){
    if(!board.automatic)return;
    check(board,board.sourceThread);
    const dir=path.join(board.board,'backlog');
    for(const k of ['tasks','drafts'])fs.mkdirSync(path.join(dir,k),{recursive:true});
    try{fs.writeFileSync(path.join(dir,'config.yml'),'project_name: "对话待办"\ndefault_status: "待办"\nstatuses: ["待办", "进行中", "待验收", "已完成"]\n',{flag:'wx'});}
    catch(e){if(e.code!=='EEXIST')throw e;}
  }
  refreshTargets();
  return {targets,projects,refreshTargets,resolveThreadBoard,check,ensure,get generation(){return generation;},get problem(){return problem;}};
}
module.exports={catalog,ordinaryRow};
