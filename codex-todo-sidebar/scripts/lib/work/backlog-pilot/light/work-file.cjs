'use strict';
// Desktop text is an input, never a command stream or an output file.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const hash=b=>createHash('sha256').update(b).digest('hex');
const signature=(group,area,raw)=>JSON.stringify([group,area,raw]);
const heading=/^\s*(\d{1,3})\s*[.．、)]\s*(.+?)\s*$/u;
function parse(text,config){
  const blocks=[];
  for(const [n,part] of text.split(/\r\n?|\n/).entries()){
    const line=part.trim();if(!line)continue;
    const match=line.match(heading);
    if(match){blocks.push({slot:match[1],group:match[2],line:n+1,items:[]});continue;}
    if(!blocks.length)blocks.push({slot:'',group:'未分组',items:[]});
    blocks.at(-1).items.push({raw:line.replace(/^[-*•]\s+/u,''),line:n+1});
  }
  const seen=new Set(),rows=[];
  for(const b of blocks){
    const rules=config.groups.find(r=>r.name===b.group);
    const {group,slot}=b;
    let area='';
    function add(raw,line,single){
      const key=signature(group,area,raw);
      if(seen.has(key))return;
      seen.add(key);
      const title=area&&!raw.startsWith(area)?area+' · '+raw:raw;
      if(!raw||title.length>200||group.length>60||raw.includes('<!--')||raw.includes('\0'))throw Error('待办文本第 '+line+' 行过长或格式异常，请核对。');
      const target=area?rules?.areas?.find(r=>r.name===area)?.target:rules?.target;
      rows.push({group,slot,area,raw,title,line,single,target});
    }
    if(b.line&&(!b.items.length||rules?.single))add(group,b.line,true);
    for(const {raw,line} of b.items){
      const region=rules?.areas?.find(r=>raw===r.name||raw.startsWith(r.name));
      if(region)area=region.name;
      if(rules?.standalone?.includes(raw))area='';
      if(region?.name===raw)continue;
      add(raw,line,false);
    }
  }
  return rows;
}
function pair(cards,rows){
  const available=new Set(cards);
  const matched=new Map();
  function pass(keyOld,keyNew){
    const old=new Map(),next=new Map();
    function put(m,k,x){if(k)m.set(k,m.has(k)?null:x);}
    for(const c of available)put(old,keyOld(c),c);
    for(const r of rows)if(!matched.has(r))put(next,keyNew(r),r);
    for(const [k,r] of next){
      const c=old.get(k);
      if(c&&r){matched.set(r,c);available.delete(c);}
    }
  }
  // First match exact content across insertions and reorderings. A changed line
  // can inherit an ID only if the remaining pair in its group is unambiguous.
  pass(c=>signature(c.work_section,c.work_area||'',c.work_text),r=>signature(r.group,r.area,r.raw));
  pass(c=>c.work_single&&!c.work_removed&&'single-'+c.work_slot,r=>r.single&&'single-'+r.slot);
  pass(c=>!c.work_removed&&!c.work_single&&signature(c.work_section,c.work_area||'',''),
    r=>!r.single&&signature(r.group,r.area,''));
  // Keep the original identity on a multi-line edit at the same positions.
  // These pairs always need a human comparison instead of a silent overwrite.
  const previous=new Set(matched.keys());
  pass(c=>!c.work_removed&&!c.work_single&&signature(c.work_section,c.work_area||'',c.work_order),
       r=>!r.single&&signature(r.group,r.area,r.line));
  for(const r of matched.keys())if(!previous.has(r))r.uncertain=true;
  return {matched,missing:[...available]};
}
function metadata(r){
  return {work_text:r.raw,work_section:r.group,work_slot:r.slot,work_single:r.single,work_area:r.area,work_removed:false};
}
function createSync(api,board,config){
  const file=config.file;
  let last='',timer,watcher,stopped=false,chain=Promise.resolve();
  const state={name:path.basename(file),message:''};
  function report(message){
    if(state.message!==message){state.message=message;api.changed?.({board:board.id,id:null});}
  }
  function snapshot(){
    const stat=fs.statSync(file);
    if(!stat.isFile()||stat.size>512*1024||!stat.size)throw Error('待办文本为空或不可读取，已保留原卡。');
    const bytes=fs.readFileSync(file);
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if(!text.trim())throw Error('待办文本为空，已保留原卡。');
    return {text,digest:hash(bytes)};
  }
  async function sync(){
    if(stopped)return;
    try{
      const {text,digest}=snapshot();
      if(last===digest){report('');return {writes:0,digest};}
      const incoming=parse(text,config);
      if(!incoming.length)throw Error('没有读到工作事项，原卡保留。');
      const view=await api.state(board);
      const old=view.items.filter(c=>c.work_source&&c.work_text);
      const {matched,missing}=pair(old,incoming);
      const valid=()=>{if(stopped||snapshot().digest!==digest)throw Error('原文仍在编辑，稍后重新核对。');};
      let writes=0;
      const patch=async(c,fields)=>{
        valid();
        await api.mutate(board,{id:c.id,action:'sync-work',revision:api.revision(board),cardVersion:c.cardVersion},{workPatch:fields});
        writes++;
      };
      let previous;
      for(const [idx,r] of incoming.entries()){
        const c=matched.get(r);
        if(c)previous=c.work_order;
        if(c){
          if(c.work_text===r.raw&&!c.work_removed)continue;
          const fields=metadata(r);
          if(c.work_text!==r.raw){
            const conflict=r.uncertain||c.work_proposal||c.title!==c.work_last_title||['已完成','已取消','进行中','待验收'].includes(c.status)||c.work_hidden;
            if(conflict&&c.title!==r.title)fields.work_proposal=r.title;
            else Object.assign(fields,{title:r.title,work_last_title:r.title,work_proposal:''});
            if(c.work_single&&c.work_group===c.work_section)fields.work_group=r.group;
          }
          await patch(c,fields);continue;
        }
        // No unambiguous replacement. Preserve every old card and surface the
        // new text for review instead of changing an unrelated card's identity.
        const uncertain=missing.some(x=>!x.work_removed&&x.work_section===r.group&&(x.work_area||'')===r.area);
        let target=null;
        if(!uncertain&&r.target&&api.resolveThreadBoard(r.target))target=r.target;
        valid();
        const sourceId='desktop-todo-'+digest+'-'+r.line;
        const following=incoming.slice(idx+1).map(n=>matched.get(n)?.work_order).find(Number.isFinite);
        let order=r.line;
        if(Number.isFinite(following)&&following<=order)order=Number.isFinite(previous)?(previous+following)/2:following-1;
        if(Number.isFinite(previous)&&order<=previous)order=previous+1;
        previous=order;
        const work={...r,target,sourceId,source:file+'#L'+r.line,order,
          review:uncertain?'原文有多项变化，请比对原卡。':/[?？]$/.test(r.raw)?'先确认原文中的问题。':''};
        await api.mutate(board,{action:'create',kind:'task',title:r.title,revision:api.revision(board)},
          {work});
        writes++;
      }
      for(const c of missing)if(!c.work_removed)await patch(c,{work_removed:true,work_ack:false});
      last=digest;report('');
      if(writes)api.changed?.({board:board.id,id:null});
      return {writes,digest};
    }catch(e){
      report(e.code==='ENOENT'?'未找到待办文本，原卡已保留。':e.message?.startsWith('待办文本')?e.message:'同步未完成，原卡保留，稍后重试。');
      return {error:state.message};
    }
  }
  const run=()=>chain=chain.then(sync,sync);
  function watch(){
    if(stopped||watcher)return;
    try{
      watcher=fs.watch(path.dirname(file),{persistent:false},(_,name)=>{
        if(name&&name.toLowerCase()!==path.basename(file).toLowerCase())return;
        clearTimeout(timer);timer=setTimeout(()=>{timer=null;void run();},550);
      });
      watcher.on('error',()=>{watcher.close();watcher=null;});
    }catch{report('暂时无法监听待办文本，原卡已保留。');}
  }
  return {state,run,tick(){watch();if(!timer)void run();},
    close(){stopped=true;clearTimeout(timer);watcher?.close();return chain;}};
}
module.exports={createSync,parse,metadata,pair};
