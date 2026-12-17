'use strict';
// Original project cards remain authoritative. Projecting a plan never sends, starts or completes work.
const fs = require('node:fs');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const home = path.resolve(__dirname,'../work/backlog-pilot');
const store=path.join(require('./profile.cjs').root,'roadmap-readbacks');
const done = row=>row.status==='已完成';
const closed = row=>done(row)||row.status==='已取消';
const tags = item=>Array.isArray(item.labels)?item.labels:[];
const has = (item,label)=>tags(item).includes(label);
const pauses = ['暂缓','等待用户','待外部条件','等待其他对话','执行异常','待核实','待排期'];
const blocked = row=>row.wait_for||row.waitFor||pauses.find(l=>has(row,l))||'';
const cardId=/^TASK-\d+(?:\.\d+)*$/;
const threadId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const sha=content=>createHash('sha256').update(content).digest('hex');
function owner(item) {
  const explicit=tags(item).filter(s=>s.startsWith('thread-owner-'));
  if(explicit.length)return explicit.length===1?explicit[0].slice(13):null;
  // A board's default navigation destination is not evidence of ownership.
  const ids=new Set((item.references||[]).map(r=>typeof r==='string'&&
    /^codex:\/\/threads\/([^/?#]+)(?:[?#].*)?$/.exec(r)?.[1]).filter(id=>id&&threadId.test(id)));
  return ids.size===1?[...ids][0]:null;
}
function parent(item){
  const keys=tags(item).filter(s=>s.startsWith('上级-'));
  return keys.length===0?'':keys.length===1?keys[0].slice(3):'?';
}
function summarize(items,thread,board){
  const own=items.filter(x=>cardId.test(x.id)&&x.kind!=='draft'&&(!x.board||x.board===board)&&owner(x)===thread);
  const all=new Map(own.map(x=>[x.id,x]));
  const view=own.filter(x=>has(x,'本期目标')||has(x,'中期')||parent(x));
  const involved=new Set(view);
  for(const x of involved){
    for(const id of (x.dependencies||[])){
      const pre=all.get(id);
      if(pre)involved.add(pre);
    }
  }
  const version=sha(JSON.stringify([board,thread,[...involved].map(x=>[x.id,x.cardVersion||sha(JSON.stringify(x))]).sort()]));
  const output={board,thread,version,goal:null,stages:[],next:null,waiting:[],attention:[]};
  const alert=message=>{if(!output.attention.includes(message))output.attention.push(message);};
  const active=own.filter(r=>!closed(r));
  const goals=active.filter(x=>has(x,'本期目标'));
  if(all.size!==own.length || goals.length>1){
    alert('有多个本期目标或重复卡号，先核负责对话和原卡。');return output;
  }
  const goal=goals[0];
  if(!goal){
    if(view.some(x=>!closed(x)))alert('仍有未结束的阶段或关联项，请核本期目标。');
    return output;
  }
  if(parent(goal)||has(goal,'中期')){alert('目标层级冲突，先核原卡。');return output;}
  const short=x=>({id:x.id,title:x.title,status:x.status,hold:blocked(x),important:has(x,'重要'),
                  ...(x.nextAction||x.next_action?{condition:x.nextAction||x.next_action}:{}),
                  ...(x.dueDate||x.due_date?{due:x.dueDate||x.due_date}:{})});
  const wait=(x,reason)=>output.waiting.push({...short(x),reason});
  function reason(x){
    if(blocked(x))return blocked(x);
    const blockedBy=(x.dependencies||[]).filter(id=>!done(all.get(id)||{}));
    return blockedBy.length?'前置待核 '+blockedBy.join('、'):'';
  }
  output.goal={...short(goal),acceptance:(goal.description||'').slice(0,360)};
  const top=reason(goal);
  if(top)wait(goal,top);
  const stages=own.filter(x=>has(x,'中期')&&parent(x)===goal.id);
  const candidates=[];
  for(const stage of stages){
    const children=own.filter(x=>parent(x)===stage.id&&has(x,'近期')&&!has(x,'中期')&&!has(x,'本期目标')&&!has(x,'远期'));
    const total=children.filter(x=>x.status!=='已取消').length;
    const count=children.filter(done).length;
    const stageHold=reason(stage);
    const report={...short(stage),done:count,total,acceptance:(stage.description||'').slice(0,220)};
    if(closed(stage)){
      if(children.some(x=>!closed(x)))alert(stage.id+' 已结束但仍有未完项。');
      output.stages.push(report);continue;
    }
    if(stageHold)wait(stage,stageHold);
    const ready=[];
    for(const row of children.filter(x=>!closed(x))){
      const hold=reason(row);
      if(hold||stageHold||top)wait(row,hold||stageHold||top);
      else ready.push(row);
    }
    if(!stageHold&&!top){
      if(total===0)alert(stage.id+' 待分解或补验收依据。');
      if(total&&count===total){report.review=true;alert(stage.id+' 近项已结，请核阶段成果。');}
      for(const row of ready)candidates.push({stage,row});
    }
    output.stages.push(report);
  }
  for(const x of active.filter(x=>parent(x))){
    const par=all.get(parent(x));
    if(!par||!(has(x,'中期')?par.id===goal.id:has(x,'近期')&&!has(x,'远期')&&has(par,'中期')&&parent(par)===goal.id))
      alert(x.id+' 上级缺失或不属于本期，核原卡。');
  }
  if(!stages.length)alert('本期目标尚未关联阶段。');
  if(stages.length&&stages.every(closed))alert('阶段已结束，请按总目标验收，取消项另核。');
  const priority=({stage,row})=>(has(row,'重要')?4:0)+(has(stage,'重要')?2:0)+(row.status==='进行中'?1:0);
  candidates.sort((a,b)=>priority(b)-priority(a)||(a.row.ordinal||0)-(b.row.ordinal||0)||a.row.id.localeCompare(b.row.id,'en',{numeric:true}));
  if(candidates.length){
    const {stage,row}=candidates[0];
    output.next={...short(row),stage:stage.id,stageTitle:stage.title,
      reason:has(row,'重要')?'已标重要':has(stage,'重要')?'阶段优先':row.status==='进行中'?'接回进行中事项':'前置已满足，沿原清单顺序',
      detail:(row.description||'').slice(0,230)};
  }
  return output;
}

function filename(board,thread,folder=store){
  if(!threadId.test(thread)||!/^[a-zA-Z0-9_-]+$/.test(board))throw Error('缺少负责对话或原清单身份');
  return path.join(folder,board+'_'+thread+'.json');
}
function readReceipt(board,thread,folder=store){
  try{
    const v=JSON.parse(fs.readFileSync(filename(board,thread,folder),'utf8'));
    return v.board===board&&v.thread===thread&&/^[0-9a-f]{64}$/.test(v.version)?v:null;
  }catch{return null;}
}
function remember(plan,phase,folder=store){
  const {board,thread,version}=plan;
  const previous=readReceipt(board,thread,folder);
  if(previous?.version===version&&previous.phase===phase&&previous.next===plan.next?.id)return previous;
  const file=filename(board,thread,folder);
  fs.mkdirSync(folder,{recursive:true});
  const receipt={board,thread,version,at:new Date().toISOString(),phase,goal:plan.goal?.id,next:plan.next?.id,meaning:'仅证明读取，不代表已执行或验收'};
  const temp=file+'.'+randomUUID()+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(receipt),{flag:'wx'});
  try{fs.renameSync(temp,file);}finally{fs.rmSync(temp,{force:true});}
  return receipt;
}
// Use the same live target inventory as the sidebar. A native project may contain
// many unrelated conversations. A title, working directory or jump hint is not a route.
function boardForThread(api,thread){return api.resolveThreadBoard(thread);}
async function load(thread){
  const api=require(path.join(home,'light/server.cjs'));
  const project=boardForThread(api,thread);
  if(!project)return null;
  const view=await api.state(project);
  if(view.project?.id!==project.id)throw Error('返回的目标清单不匹配。');
  return summarize(view.items,thread,project.id);
}
async function progress(thread,input){
  // Host identity and the whole plan version are required, not just a familiar task number.
  if(!thread||process.env.CODEX_THREAD_ID!==thread)throw Error('只能从负责对话回写。');
  const api=require(path.join(home,'light/server.cjs'));
  const board=boardForThread(api,thread);
  if(!board||board.id!==input.board)throw Error('清单与负责对话不一致。');
  const state=await api.state(board),plan=summarize(state.items,thread,board.id);
  const card=state.items.find(x=>x.id===input.id);
  if(!card||owner(card)!==thread||!has(card,'近期')||!parent(card)||closed(card))throw Error('只更新原对话未结的近期原卡。');
  const {summary,evidence}=input;
  if(![summary,evidence].every(x=>typeof x==='string'&&x.trim()&&x.length<=450&&!/[\x00\r\n]|<!--/.test(x)))
    throw Error('需要说明实际进展和可核证据。');
  const eventId='PLAN-'+sha(JSON.stringify([board.id,thread,card.id,summary,evidence]));
  if(card.last_event===eventId||card.implementationNotes?.includes(eventId))return {id:card.id,duplicate:true};
  if(input.version!==plan.version||plan.next?.id!==input.id||card.status==='待验收')
    throw Error('安排或状态已变，先核原结果和当前要求。');
  const text=new Date().toISOString()+' · 进展 · '+summary.trim()+'\n\n依据：'+evidence.trim()+'\n\n'+eventId;
  await api.mutate(board,{action:'edit',id:card.id,revision:state.revision},{
    sourceThread:thread,home:board,eventUpdate:{eventId,turnId:process.env.CODEX_TURN_ID||'',status:'进行中',evidence:text}
  });
  const saved=await api.detail(board,card.id);
  if(!saved.implementationNotes?.includes(eventId))throw Error('未核到原卡进展，先查原记录。');
  return {id:card.id,status:saved.status,version:saved.cardVersion,verified_write:true,business_accepted:false};
}
function brief(plan){
  if(!plan||!plan.goal&&!plan.attention.length)return null;
  const active=plan.stages.filter(x=>!closed(x));
  const relevant=active.find(x=>x.id===plan.next?.stage)||active[0];
  return {board:plan.board,thread:plan.thread,version:plan.version,goal:plan.goal,
    stage:relevant||null,openStages:active.length,next:plan.next,waiting:plan.waiting.slice(0,3),
    waitCount:plan.waiting.length,attention:plan.attention.slice(0,4),
    guidance:'沿用户最新要求和在途结果重排。建议项不授权执行。交付只核原任务，已验进展写回原卡。'};
}
async function weekly(){
  const api=require(path.join(home,'light/server.cjs')),rows=[];
  for(const p of api.projects){
    let state;
    try{state=await api.state(p);}catch{rows.push({board:p.id,unavailable:true});continue;}
    for(const thread of new Set(state.items.filter(x=>has(x,'本期目标')&&!closed(x)).map(owner))){
      let mapped;
      try{mapped=boardForThread(api,thread);}catch{rows.push({board:p.id,unmapped:true});continue;}
      if(!thread||mapped?.id!==p.id){
        rows.push({board:p.id,unmapped:true});continue;
      }
      const v=summarize(state.items,thread,p.id);
      const last=readReceipt(p.id,thread);
      rows.push({board:p.id,thread,goal:v.goal?.id,stages:v.stages.length,next:v.next?.id,
        attention:v.attention,waiting:v.waiting.length,read_current_version:last?.version===v.version});
    }
  }
  return rows;
}
module.exports={summarize,readReceipt,remember,brief,load,weekly,progress,boardForThread,owner};
if(require.main===module)(async()=>{
  const [command,thread=process.env.CODEX_THREAD_ID,phase='resume']=process.argv.slice(2);
  if(command==='weekly')return weekly();
  if(command==='progress')return progress(thread,JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,'')));
  if(!['show','read'].includes(command))throw Error('使用 show、read、progress、weekly');
  const plan=await load(thread);
  if(command==='show')return plan;
  let summary=brief(plan);
  if(plan&&process.env.CODEX_THREAD_ID===thread&&['start','resume','correction','finish'].includes(phase)){
    const last=readReceipt(plan.board,thread);
    if(!summary&&last?.goal)summary={board:plan.board,thread,version:plan.version,goal:null,next:null,attention:['原目标已撤下，先核新方向。']};
    if(!summary)return null;
    if(last&&last.version!==plan.version){
      summary.recheck=true;
      summary.previous_candidate=last.next;
      summary.change='安排或回执有变化，核对正在执行的结果后再决定下一步。';
    }
    summary.receipt=remember(plan,phase);
  }
  return summary;
})().then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e.message);process.exitCode=1;});
