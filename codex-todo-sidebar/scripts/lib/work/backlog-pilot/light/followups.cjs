'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {DatabaseSync} = require('node:sqlite');
const {createHash} = require('node:crypto');
const {setImmediate:yieldToUI} = require('node:timers/promises');
const hash = text => createHash('sha256').update(text).digest('hex');

// Only direct user text has capture semantics. Log output, quoted examples, other
// agents' packets and transport retries must never be interpreted as instructions.
function parseIntent(text) {
  if (typeof text!=='string' || text.length>6000) return null;
  const value=text.trim().replace(/^[。 ，,]+/u,'');
  if (/^(?:#|<|\[跨对话队列|【Skill 发布交接】)/.test(value) || /(?:不要|不用|别再|不需要)(?:帮我)?(?:记|加|建|存|写)/.test(value)) return null;
  if (/[?？]$/.test(value)||/[\x00-\x08]|<!--|```|(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{12,}|密码|密钥|验证码|私钥|访问令牌/i.test(value)) return null;
  const ref=/^【待办引用｜[^｜】]+｜([a-z0-9-]+)\/((?:TASK|DRAFT)-\d+(?:\.\d+)*)｜([^】]+)】\s*([\s\S]*)$/u.exec(value);
  if (ref) {
    const [,board,id,title,raw]=ref;
    if(raw.includes('【待办引用'))return null;
    const instruction=raw.trim().replace(/[。！!]+$/u,'');
    const change={board,id,title};
    if (/^(?:请|帮我)?(?:标记为已完成|标为已完成|这条已完成|确认已完成|已经完成|已完成)$/.test(instruction))return {...change,status:'已完成'};
    if (/^(?:请|帮我)?(?:取消这条待办|取消这条|这条取消|取消该事项|撤销这条待办)$/.test(instruction))return {...change,status:'已取消'};
    if (/^(?:恢复为待办|重新打开这条待办)$/.test(instruction))return {...change,status:'待办',waitFor:''};
    const rename=/^(?:标题改为|修改标题为|这条改成|更正为)[：:， ]*(.{2,200})$/u.exec(instruction);
    if(rename&&rename[1].trim())return {...change,newTitle:rename[1].trim()};
    const wait=/^(暂缓|暂停这条|等我确认|等我提供|等待用户|等外部条件|等待其他对话|执行异常|受阻)[，：: ]*(.{0,350})$/u.exec(instruction);
    if(wait)return {...change,waitFor:({'暂停这条':'暂缓','等我确认':'等待用户','等我提供':'等待用户','受阻':'执行异常','等外部条件':'待外部条件'})[wait[1]]||wait[1],nextAction:wait[2]};
    const plan=/^(?:执行步骤|按以下顺序(?:执行|修改)|追加步骤)[：:\s]+([\s\S]+)$/u.exec(instruction);
    if(plan){
      const stepTexts=plan[1].split(/\n/).map(s=>s.trim().replace(/^(?:[-*]|\d+[.)、])\s*/,'')).filter(Boolean);
      if(stepTexts.length&&stepTexts.every(s=>s.length<=200))return {...change,stepTexts:[...new Set(stepTexts)]};
    }
    if(/^(?:请|帮我)?(?:执行这条|按原卡执行|继续这条|处理这条|执行这个待办|继续执行)$/.test(instruction))return {...change,link:true};
    return null;
  }
  const m=/^(?:请|麻烦)?(?:你)?(?:帮我|给我)?(记一条灵感|记个灵感|记下这个灵感|灵感|想法先记下|加入远期待办|远期待办|加入中期待办|中期待办|以后要做|后面要做|加入近期待办|近期待办|加入待办(?:清单)?|新增待办|待办|记下(?:来)?|记一下|先记下(?:来)?)[：:，,\s]+(.{2,200})$/u.exec(value);
  if(!m){
    const suffix=/^(?:请|麻烦)?(?:帮我|给我)?把(.{2,160}?)(?:加到|列入|加入|记到|放进)(近期待办|中期待办|远期待办|待办清单|灵感(?:区)?)[。！]?$/u.exec(value);
    if(suffix&&!/^(?:这个|这件事|刚才的|以上|上面)/.test(suffix[1])){
      return {title:suffix[1],kind:/^(灵感|远期)/.test(suffix[2])?'draft':'task',horizon:suffix[2]==='中期待办'?'远期':'近期'};
    }
    const natural=/^(?:请|麻烦)?(?:帮我|给我)?(?:先记下(?:来)?|记一下|记下来|加一条待办|新建一条待办|后面要做|以后要做|记个灵感|记一条灵感)([^，。？：:\s].{2,150})[。]?$/.exec(value);
    if(natural&&!/怎么|是否|例子|如果|代码|暂时别|撤销|之前那条|这句话/.test(natural[1]))
      return {kind:value.includes('灵感')?'draft':'task',title:natural[1].replace(/。$/,''),horizon:/后面要做|以后要做/.test(value)?'远期':'近期'};
    if(/^(?:这个|这件事|这条|这个事情)(?:先)?(?:记下来|记一下|以后再做|后面再做|后面还要继续做)[。！!]*$/.test(value))
      return {title:'核对这条聊天里提到的后续事项',kind:'draft',review:true};
    if(/^(?:等下(?:一)?次|下次).{1,90}(?:以后|之后|时|再)(?:再)?(?:验证|核对|复查|测试|处理)[。！!]*$/.test(value))
      return {title:value,kind:'task',horizon:'远期',condition:true};
    return null;
  }
  const title=m[2].trim();
  if(!title||/^(?:“|「|例如|比如|如果你|不要|不用|别记)/.test(title))return null;
  const idea=/灵感|想法|远期/.test(m[1])||/^(?:灵感|想法)[：:]/.test(title);
  return {title,kind:idea?'draft':'task',horizon:/中期|远期|以后|后面/.test(m[1])?'远期':'近期'};
}

async function record(api, board, thread, event) {
  const p=event?.payload,i=p?.item;
  if(event?.type!=='event_msg'||p?.type!=='item_completed'||p.thread_id!==thread||!p.turn_id||
      i?.type!=='UserMessage'||!i.id||!Array.isArray(i.content))return 'ignore';
  const messages=i.content.filter(c=>c.type==='text'&&c.text?.trim());
  if(messages.length!==1)return 'ignore';
  const raw=messages[0].text;
  const command=parseIntent(raw.includes('## My request:')&&raw.trimStart().startsWith('# Files mentioned by the user:')?raw.split('## My request:').at(-1):raw);
  if(!command)return 'ignore';
  const eventId=hash(thread+'/'+(i.client_id||i.id));
  const revision=api.revision(board);
  if(!command.id){
    const title=command.review?command.title+' · '+event.timestamp.slice(0,10)+' · '+i.id.slice(-5):command.title;
    const saved=await api.mutate(board,{action:'create',kind:command.kind,horizon:command.horizon,title,revision,
      description:command.review?'待核实原意，见原聊天对应消息。':'来自聊天中的明确记录要求。'},
      {sourceThread:thread,home:board,captureId:eventId,review:command.review,condition:command.condition,
        eventReference:'原消息 '+p.turn_id+' / '+i.id});
    return saved?.duplicate?'duplicate':'created';
  }
  const source=api.projects.find(b=>b.id===command.board);
  if(!source)return 'needs_review';
  const before=api.revision(source);
  let card;
  try{card=await api.threadDetail(board,thread,(source.id===board.id?'':source.id+'/')+command.id);}
  catch(e){if(e.status===404||e.status===409)return 'needs_review';throw e;}
  if(card.last_event===eventId)return 'duplicate';
  if(card.title.replace(/\s+/g,' ').trim()!==command.title||Date.parse(card.updatedAt||card.createdAt)>Date.parse(event.timestamp))return 'needs_review';
  if(card.kind==='draft'&&!command.newTitle)return 'needs_review';
  if(['已完成','已取消'].includes(card.status)&&command.status!=='待办')return 'needs_review';
  const action=command.status||(command.stepTexts?'追加执行步骤':command.waitFor|| (command.newTitle?'修订标题':'引用原卡执行'));
  const update={...command,title:command.newTitle,eventId,turnId:p.turn_id,
    evidence:event.timestamp+' · '+action+' · 原消息 '+i.id};
  try{
    await api.mutate(source,{action:'from-user-event',id:command.id,cardVersion:card.cardVersion,revision:before},
      {home:board,sourceThread:thread,eventUpdate:update});
    return 'updated';
  }catch(e){
    if(e.status===400||e.status===409&&/负责对话|原计划|步骤过多|已变化/.test(e.message))return 'needs_review';
    throw e;
  }
}

// A restored transcript can retain its original creation time. Locate the
// first new complete record by timestamp, without replaying earlier sessions.
function restoredStart(fd,size,since) {
  let end=size;
  const block=Buffer.alloc(256*1024);
  while(end>0){
    const start=Math.max(0,end-block.length);
    const count=fs.readSync(fd,block,0,end-start,start);
    let tail=count;
    for(let at=count-1;at>=0;at--){
      if(block[at]!==10)continue;
      if(tail<count){
        const prefix=block.toString('utf8',at+1,Math.min(tail,at+100));
        const stamp=/^\{"timestamp":"([^"]+)"/.exec(prefix);
        if(stamp&&Date.parse(stamp[1])<since)return start+tail+1;
      }
      tail=at;
    }
    end=start;
  }
  return 0;
}

function createReader(api, directory, home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex'), worklog=null,wake=null) {
  const checkpoint=path.join(directory,'sidebar-capture.json');
  const started=Date.now();
  let progress;
  try{progress=JSON.parse(fs.readFileSync(checkpoint,'utf8'));}
  catch(e){if(e.code!=='ENOENT')throw e;progress={since:started,offsets:{},review:[],created:0,updated:0};}
  let running=null;
  // Dynamic onboarding begins here, not at the original static reader's
  // installation. Persist the boundary even if no eligible threads exist yet.
  const upgrading=!Number.isFinite(progress.localSince);
  if(upgrading)progress.localSince=started;
  const save=()=>{
    fs.mkdirSync(directory,{recursive:true});
    const tmp=checkpoint+'.'+process.pid+'.tmp';
    try{fs.writeFileSync(tmp,JSON.stringify(progress));fs.renameSync(tmp,checkpoint);}
    finally{fs.rmSync(tmp,{force:true});}
  };
  // Coalesce native index and transcript notifications on the broker's existing loop.
  // Watch only directories with current automatic routes, never walk old sessions.
  const watches=new Map();
  let closed=false;
  function subscribe(sources){
    if(!wake||closed)return;
    const dirs=new Map([[home,new Set(['state_5.sqlite','state_5.sqlite-wal','state_5.sqlite-journal'])]]);
    for(const {automatic,file} of sources){
      if(!automatic)continue;
      const dir=path.dirname(file);
      if(!dirs.has(dir))dirs.set(dir,new Set());
      dirs.get(dir).add(path.basename(file));
    }
    for(const [dir,entry] of watches)if(!dirs.has(dir)){entry.watcher.close();watches.delete(dir);}
    for(const [dir,names] of dirs){
      if(watches.has(dir)){watches.get(dir).names=names;continue;}
      try{
        const watcher=fs.watch(dir,{persistent:false},(_,name)=>{
          if(!closed&&(!name||watches.get(dir)?.names.has(name)))wake();
        });
        watches.set(dir,{names,watcher});
        watcher.on('error',()=>{watcher.close();watches.delete(dir);});
      }catch{} // Existing heartbeat still reconciles missed file notifications.
    }
  }
  async function scan(){
    api.refreshTargets?.();
    const boards=new Map(api.projects.map(b=>[b.id,b]));
    const db=new DatabaseSync(path.join(home,'state_5.sqlite'),{readOnly:true,timeout:350});
    let sources;
    try{
      const query=db.prepare('SELECT rollout_path FROM threads WHERE id=? AND archived=0');
      const active=worklog?worklog.activitySources(api.targets):api.targets;
      sources=active.map(t=>({...t,file:query.get(t.id)?.rollout_path})).filter(t=>t.file&&(t.readOnly||boards.has(t.board)));
    }finally{db.close();}
    subscribe(sources);
    let changed=upgrading&&!progress.localInitialized;
    progress.localInitialized=true;
    const failures=[];
    for(const source of sources){
      const {id,file}=source;
      const previous=progress.offsets[id];
      const since=source.automatic?progress.localSince:progress.since;
      let fd;
      try{
        const stat=fs.statSync(file);
        const identity=hash(file+'|'+stat.birthtimeMs);
        if(!previous&&(source.automatic?stat.mtimeMs<since:!progress.initialized)){
          progress.offsets[id]={identity,position:stat.size};changed=true;continue;
        }
        const continuous=previous?.identity===identity&&previous.position<=stat.size;
        if(continuous&&previous.position===stat.size)continue;
        fd=fs.openSync(file,'r');
        const position=continuous?previous.position:restoredStart(fd,stat.size,since);
        if(position===stat.size){
          progress.offsets[id]={identity,position};changed=true;continue;
        }
        const chunk=Buffer.alloc(Math.min(2*1024*1024,stat.size-position));
        const count=fs.readSync(fd,chunk,0,chunk.length,position);
        let cursor=0;
        while(cursor<count){
          const end=chunk.indexOf(10,cursor);
          if(end<0||end>=count)break;
          const line=chunk.subarray(cursor,end);
          cursor=end+1;
          worklog?.observe(id,line);
          if(source.readOnly||!line.includes('"UserMessage"')||!line.includes('"item_completed"'))continue;
          let event;
          try{event=JSON.parse(line.toString('utf8'));}catch{continue;}
          if(!(Date.parse(event.timestamp)>=since))continue;
          const result=await record(api,boards.get(source.board),id,event);
          if(result==='created'||result==='updated'){
            progress[result]++;
            if(result==='updated')progress.review=progress.review.filter(x=>x.thread!==id);
          }
          if(result==='needs_review'){
            const item=event.payload.item.id;
            if(!progress.review.some(x=>x.item===item))progress.review.push({thread:id,item,turn:event.payload.turn_id});
            progress.review=progress.review.slice(-80);
          }
        }
        // An oversized non-message line can span multiple chunks. Keep partial lines for the next read.
        if(!cursor&&count===2*1024*1024)cursor=count;
        if(cursor){progress.offsets[id]={identity,position:position+cursor};changed=true;}
      }catch(e){if(e.code!=='ENOENT')failures.push({thread:id,code:e.code||e.status||'read'});}
      finally{if(fd!==undefined)fs.closeSync(fd);}
      await yieldToUI();
    }
    worklog?.commit();
    progress.initialized=true;
    if(changed||JSON.stringify(failures)!==JSON.stringify(progress.failures)){progress.failures=failures;save();}
  }
  return {
    close(){closed=true;for(const {watcher} of watches.values())watcher.close();watches.clear();},
    sync(){if(!running)running=scan().finally(()=>{running=null;});return running;},
    status(thread){return {review:progress.review.filter(x=>x.thread===thread),failed:!!progress.failures?.some(x=>x.thread===thread)};}
  };
}
module.exports={parseIntent,record,createReader};
