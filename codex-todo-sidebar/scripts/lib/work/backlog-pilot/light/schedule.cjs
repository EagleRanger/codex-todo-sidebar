'use strict';
const {clean}=require('./worklog.cjs');
function reviewed(){return null;}
function parse(value){
  try{return JSON.parse(value||'null');}catch{return null;}
}

function describe(row){
  if(!row)return '';
  return clean(row.brief||row.title,Infinity);
}

const retestLabel={pass:'通过',fail:'未通过',blocked:'待解阻'};
function factLabel(f){
  if(!f)return '';
  if(f.reply)return '第'+f.reply.round+'轮复测 · '+(retestLabel[f.reply.result]||'待核');
  return ({resume:'待接回原任务',parked:'插办中 · 原单暂挂',deferred:'已暂存',held:'暂缓',started:'已有开工记录',
    claimed:'已领 · 待开工',before:'本步前处理',before_step:'后续步骤前处理',review:'待核顺序',
    check_result:f.replied?'已答复 · 待核成果':'收件回合结束 · 待核收',received:'已送达 · 未见开工记录',
    queued:'已入队 · 待确认送达'})[f.stage]||'';
}
function factDetails(f){
  if(!f)return [];
  return [f.position?'收件方顺序 '+f.position+' · 原序号 '+f.seq:'',
    f.arrived?'已送达原对话':'尚无同票送达凭据',factLabel(f),
    f.reply?'复测回执 '+f.reply.id+' · 仅指本轮复测，工程仍按原清单验收':''].filter(Boolean);
}
function compareWork(a,b){
  const x=a.queueFact,y=b.queueFact;
  return (x?.order??11)-(y?.order??11)||(x?.position??Infinity)-(y?.position??Infinity)||(x?.seq??0)-(y?.seq??0);
}
function classify(row,record,observed){
  const fact=record.queueFact||row.queueFact;
  if(fact)row={...row,queueFact:fact};
  if(fact?.reply&&record.state!=='done')return {...row,displayStatus:'已核历史',caption:factLabel(fact),detailLines:factDetails(fact)};
  const evidence=reviewed(record);
  if(evidence&&row.displayStatus!=='已做完'){
    return {...row,title:describe(record),displayStatus:'已核历史',caption:'已由后续处理',reason:evidence.summary,
      detailLines:['原票 '+row.id,'依据回合 '+evidence.turn,...(evidence.message?['回执 '+evidence.message]:[])]};
  }
  if(row.displayStatus==='已做完'||row.displayStatus==='需处理')return row;
  const phase=row.activity?.stage;
  if(['held','deferred','parked','resume'].includes(fact?.stage))
    return {...row,displayStatus:'待接回',caption:factLabel(fact)};
  if(['received','check_result'].includes(fact?.stage))
    return {...row,displayStatus:'待核收',caption:factLabel(fact)};
  if(['before','before_step','review'].includes(fact?.stage))
    return {...row,displayStatus:'排队中',caption:factLabel(fact)};
  if(phase==='native_reply_observed')return {...row,displayStatus:'待核收',caption:'已有答复 · 待核收'};
  if(row.phase==='returning')return {...row,displayStatus:'待接回',caption:'插单已验 · 接回原任务'};
  if(['consumed_unclaimed','interrupted','reported_waiting_review'].includes(phase))
    return {...row,displayStatus:'待核收',caption:phase==='consumed_unclaimed'?'已有收件 · 待核结果':'待核收'};
  if(phase==='deferred_by_receiver'||row.phase==='held'||row.activity?.stage?.startsWith('reported_'))
    return {...row,displayStatus:'待接回',caption:row.receiverOrder?.beforeStep?'排在「'+row.receiverOrder.beforeStep+'」之前':'已暂存 · 等待接回'};
  if(['running','insert'].includes(row.phase)&&record.execution_turn&&
      (record.execution_turn!==observed.turnId||['completed','interrupted','needs_input'].includes(observed.phase)))
    return {...row,displayStatus:'待核收',caption:'旧回合 · 待核收',reason:'原单尚未结清，当前没有同一回合的执行依据。'};
  if(fact?.stage==='claimed')return {...row,displayStatus:'排队中',caption:factLabel(fact)};
  if(fact?.stage==='queued'&&row.displayStatus==='正在做')return {...row,displayStatus:'排队中',caption:factLabel(fact)};
  return row;
}

function taskStatus(row){
  if(row.state==='done')return '已交付';
  if(row.queueFact?.reply)return factLabel(row.queueFact);
  if(row.state==='returning')return '待接回';
  if(row.state==='held')return '暂缓';
  if(['desktop_not_sent','host_blocked','not_sent'].includes(row.notice))return '未送达';
  if(row.queueFact)return factLabel(row.queueFact);
  if(parse(row.delivery_trace)?.delivery?.finalMessageId)return '已答复 · 待核收';
  if(row.first_action)return '已有开工记录';
  if(row.claimed_at)return '已领 · 待开工';
  if(row.notice==='consumed'||parse(row.transport_receipt)?.itemId)return '已收 · 待领取';
  return row.notice==='queued'?'已入队':'待确认收件';
}

function stepsFrom(text){
  return typeof text==='string'?text.split(/(?:\s*→\s*|\n+)/).map(s=>clean(s,Infinity)).filter(Boolean):[];
}

function buildSchedule({agenda,records,observed,thread,turns=[],names=new Map(),now=Date.now()}){
  const byId=new Map(records.map(row=>[row.id,row]));
  const current=turns.find(t=>t.turn===observed.turnId);
  const inTurn=['active','in_flight'].includes(observed.phase)&&!['answered','interrupted'].includes(current?.phase);
  const actual=observed.nativeWork;
  const plan=agenda.decision;
  const sameTurn=plan?.turnId&&plan.turnId===observed.turnId;
  const livePlan=sameTurn&&inTurn?plan:null;
  const active=records.filter(r=>r.target===thread&&!reviewed(r)&&!r.work_disposition);
  const overlay=active.find(r=>r.id===agenda.activeInsert);
  const parent=active.find(r=>r.state==='running');
  const running=overlay||parent;
  const liveOrder=running&&running.execution_turn===observed.turnId&&inTurn;
  const back=overlay&&agenda.returnTo;
  const point=agenda.checkpoint;
  const result={steps:[],activity:[],assigned:[],history:[],revision:sameTurn?agenda.revision||0:0};
  const source=(part,id)=>current?{thread,turn:current.turn,part,...(id&&{id})}:undefined;
  const titleRef=current?.titleSource||current?.inputs[0]&&{part:'input',id:current.inputs[0].id};
  const add=(kind,text,id,detail,ref)=>{
    const label=clean(text,Infinity);
    if(label&&!result.steps.some(s=>s.text===label&&s.id===id))
      result.steps.push({kind,text:label,id,detail:clean(detail,Infinity),...(ref&&{ref})});
  };
  const note=current?.notes?.at(-1);
  const laterInput=current?.inputs?.at(-1);
  const newRequest=inTurn&&laterInput&&current.inputs.length>1&&
    Date.parse(laterInput.at)>Date.parse(livePlan?.reviewedInput?.at||livePlan?.at||note?.at||current.inputs[0].at);
  const change=livePlan&&agenda.planReview?.latestInput;
  if(livePlan?.waitFor)add('等待',livePlan.waitFor);
  if(overlay?.state==='returning'){
    add('待接回',back?.resume||back?.step,overlay.id,overlay.revised_version?'接回版本 '+overlay.revised_version:overlay.result);
  }else if(overlay&&liveOrder){
    add(parse(overlay.first_action)?.at?'插办中':'插单待开工',describe(overlay),overlay.id,overlay.reason);
    if(livePlan)add('当前步骤',livePlan.next);
  }else if(livePlan){
    add(livePlan.waitFor?'条件满足后':actual?'当前步骤':'本轮安排',livePlan.next);
  }else if(liveOrder){
    add(parse(running.first_action)?.at?'当前步骤':'待开工',point?.step||describe(running),running.id);
  }else if(inTurn&&current?.plan?.length){
    for(const part of current.plan)add(part.status==='completed'?'已完成':part.status==='in_progress'?'当前步骤':'接下来',part.text);
  }else if(inTurn&&(note||actual||current)){
    const ref=note?source('note',note.id):titleRef&&source(titleRef.part,titleRef.id);
    add(note?'最新进展':actual?'当前动作':'已收到',note?.text||actual?.input?.title||current?.title,undefined,undefined,ref);
  }else if(sameTurn&&plan.waitFor){
    add('等待',plan.waitFor);add('条件满足后',plan.next);
  }else if(observed.phase==='needs_input'&&current){
    // A completed report may mention a waiting filter. Keep the real request state separate.
    const answered=current.phase==='answered'&&current.reply;
    const prompt=current.needsReply??/待你确认|请你|请确认|需要你|[？?]/.test(current.reply||'');
    const ref=answered?source('reply'):note?source('note',note.id):titleRef&&source(titleRef.part,titleRef.id);
    add(answered&&!prompt?'最近答复':'待确认',current.reply||note?.text||current.title,undefined,undefined,ref);
  }
  if(change||newRequest){
    add('新要求待排序',laterInput?.title||'已收到新的输入，等当前动作返回后核对整组依赖。',undefined,
      laterInput?.source?'来自 '+(names.get(laterInput.source)||'其他对话'):'原步骤先保留',laterInput&&source('input',laterInput.id));
  }
  if(overlay?.state==='insert'&&back)add(liveOrder?'插完接回':'原单待核',back.resume||back.step,overlay.id,back.step);
  const advice=(agenda.review||[]).filter(r=>byId.has(r.id)&&!reviewed(byId.get(r.id))&&!byId.get(r.id).queueFact?.reply&&byId.get(r.id).queueFact?.stageRole!=='receipt')
    .sort((a,b)=>compareWork(byId.get(a.id),byId.get(b.id)));
  if(current&&inTurn&&current.plan?.length&&livePlan){
    for(const part of current.plan)if(part.status==='pending')add('接下来',part.text);
  }
  if((liveOrder||actual)&&agenda.card){
    const card=agenda.card;
    const open=card.steps.filter(step=>!step.done);
    result.progress={key:card.key,title:card.title,done:card.steps.length-open.length,total:card.steps.length};
    if(!livePlan&&open.length)add('原卡下一步',open[0].text);
  }
  const future=overlay?.state==='returning'?back?.upcoming:liveOrder?point?.upcoming:null;
  const nextSteps=[...new Set([...(future||[]).map(s=>s.step),...stepsFrom(livePlan?.carry)])];
  const planned=new Set();
  function pending(item){
    if(planned.has(item.id))return;
    planned.add(item.id);
    const row=byId.get(item.id);
    const title=describe(row)||item.title;
    const kind=item.action==='before_step'?'此前待处理':item.action==='wait_for_dependency'?'等前置':item.action==='before'?'待确认插办':'待核顺序';
    add(kind,title,item.id,[item.beforeStep?'在「'+item.beforeStep+'」之前':'',item.reason].filter(Boolean).join(' · '));
  }
  for(const item of advice)if(!item.beforeStep)pending(item);
  for(const step of nextSteps){
    for(const item of advice)if(item.beforeStep===step)pending(item);
    add('接下来',step);
  }
  for(const item of advice)pending(item);
  if(livePlan?.impact)result.reason=clean(livePlan.impact,Infinity);
  else if(overlay?.reason)result.reason=clean(overlay.reason,Infinity);
  if(livePlan||liveOrder||change||newRequest)result.at=laterInput&&newRequest?laterInput.at:livePlan?.at||running?.claimed_at;
  if(inTurn&&note&&!result.steps.some(s=>s.text===note.text)){
    result.latest=note.text;result.latestRef=source('note',note.id);
  }
  if(current&&inTurn){
    result.task=current.title;
    if(titleRef)result.taskRef=source(titleRef.part,titleRef.id);
    result.activity=current.notes.slice(-6).slice().reverse().map(n=>({text:n.text,at:n.at,ref:source('note',n.id)}));
    if(current.inputs.length>1)result.changes=current.inputs.slice(1).map(i=>({text:i.title,at:i.at,ref:source('input',i.id),source:i.source?names.get(i.source)||'其他对话':'用户'}));
  }
  for(const row of records){
    if(row.source!==thread||row.target===thread||reviewed(row)||row.state==='cancelled'||row.queueFact?.stageRole==='receipt')continue;
    if(row.state!=='done'&&(!row.enqueued_at||now-Date.parse(row.enqueued_at)>86400000))continue;
    if(row.state==='done'&&(!row.completed_at||now-Date.parse(row.completed_at)>86400000))continue;
    const target=names.get(row.target)||parse(row.transport_receipt)?.nativeTarget?.title||'协作对话 '+row.target.slice(-6);
    result.assigned.push({id:row.id,name:target,title:describe(row),state:taskStatus(row),queueFact:row.queueFact,detail:factDetails(row.queueFact)});
  }
  if(current&&inTurn)for(const member of current.delegates){
    if(records.some(r=>r.source===thread&&r.target===member.target&&parse(r.transport_receipt)?.itemId===member.id))continue;
    result.assigned.push({id:member.id,name:names.get(member.target)||member.title||'协作任务 '+member.target.slice(-6),state:member.status});
  }
  result.history=turns.filter(t=>t.phase!=='active'&&t.title).map(t=>({
    turn:t.turn,title:t.title,phase:t.phase,reply:t.reply,at:t.at,
    ref:t.reply?{thread,turn:t.turn,part:'reply'}:undefined,
    inputRef:t.inputs?.[0]?{thread,turn:t.turn,part:'input',id:t.inputs[0].id}:undefined
  }));
  if(result.assigned.length){
    const unique=new Map();
    for(const item of result.assigned){
      const key=item.id||item.name+'|'+item.state;
      if(!unique.has(key))unique.set(key,item);
    }
    result.assigned=[...unique.values()].sort(compareWork);
  }
  if(inTurn&&agenda.revision&&livePlan&&current?.inputs?.length>1&&!result.reason)
    result.reason=clean(livePlan.trigger,Infinity);
  return result;
}

// Keep the source and the ledger position in details. Only the local action
// list gets a contiguous number. Project dispatches retain their own units.
function localWork(row,record){
  const f=row.queueFact,stage=record?.notice_kind==='stage'||row.origin?.kind==='stage';
  if(row.displayStatus==='已做完'||row.state==='cancelled'||f?.reply)return {...row,backlog:false};
  if(stage&&['waiting','held'].includes(record?.state||row.phase)){
    const proof=record&&reviewed(record);
    const origin=row.origin||parse(record?.stage_meta);
    const source=['原序号 #'+(record?.seq??row.seq),'原单 '+row.id,
      origin?.authorName,origin?.author&&'来源对话 '+origin.author,origin?.turn&&'来源回合 '+origin.turn,
      proof?.source&&'核定依据 '+proof.source,record?.stageBody].filter(Boolean);
    // A return for review may need attention without blocking unrelated work.
    const action=!proof&&(f?.stageRole==='review'||(!f?.stageRole&&!!origin?.wait));
    return {...row,backlog:action,stageReceipt:!action,
      displayStatus:action?'待核收':proof?'已核历史':'阶段回执',
      caption:proof?'已核历史':action?'待本对话判断':'阶段反馈',
      reason:proof?.summary||(!action?'仅供查阅':'请核对原回执'),
      detailLines:[...source,...(proof?['核定回合 '+proof.turn]:[])]};
  }
  if(['已核历史','正在做'].includes(row.displayStatus)||['held','parked','deferred'].includes(f?.stage))
    return {...row,backlog:false};
  return {...row,backlog:['需处理','排队中','待核收','待接回'].includes(row.displayStatus)};
}
function orderRows(context,items,plan){
  const byId=new Map(context.records.map(row=>[row.id,row]));
  const rank=new Map();
  for(const step of plan.steps||[])if(step.id&&!rank.has(step.id))rank.set(step.id,rank.size);
  const shown=[...new Map(items.filter(i=>!i.target||i.target===context.thread).map(i=>[i.id,i])).values()].map(item=>{
    const record=byId.get(item.id);
    if(!record){
      return item;
    }
    const row=classify(item,record,context.observed);
    if(row.displayStatus==='已核历史')return row;
    const step=plan.steps?.find(s=>s.id===item.id);
    const source=record.source===context.thread?null:context.names.get(record.source);
    return {...row,title:describe(record)||row.title,detailLines:[...(row.detailLines||[]),
      ...(source?['来自 '+source]:[]),...factDetails(row.queueFact),...(step?.detail?[step.detail]:[])]};
  }).sort((a,b)=>compareWork(a,b)||(rank.get(a.id)??1e6)-(rank.get(b.id)??1e6));
  const native=context.observed.nativeWork;
  if(native?.input?.turnId&&native.input.title&&!shown.some(r=>r.displayStatus==='正在做'||r.phase==='active_turn')){
    shown.unshift({id:'native-turn:'+native.input.turnId,target:context.thread,title:clean(native.input.title),phase:'active_turn',
      displayStatus:'正在做',state:'running',caption:'本轮有实际操作',activityAt:native.action?.at});
  }
  let position=0;
  return shown.map(item=>{
    const row=localWork(item,byId.get(item.id));
    if(row.backlog)row.backlogPosition=++position;
    return row;
  });
}

module.exports={buildSchedule,orderRows};
