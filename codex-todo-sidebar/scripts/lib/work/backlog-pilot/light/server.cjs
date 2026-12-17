'use strict';
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const ownership=require('./thread-ownership.cjs');
const roadmap=require('./roadmap.cjs');
const workFile=require('./work-file.cjs');
let workReader;
const {projects:registered}=require('../../../scripts/profile.cjs');
const directory=require('./local-threads.cjs').catalog(registered,ownership.targets);
const {projects,targets,refreshTargets,resolveThreadBoard}=directory;
const availableTargets=()=>ownership.availableTargets(targets);
function fail(message,status=400){return Object.assign(new Error(message),{status});}
function project(id){const direct=projects.find(p=>p.id===id);if(direct)return direct;const matches=projects.filter(p=>p.nativeProjectId===id);if(matches.length!==1)throw fail('项目未接入或包含多个清单，请选择准确项目。',404);return matches[0];}
function revision(p){const h=crypto.createHash('sha256');for(const kind of ['tasks','drafts']){
  const d=path.join(p.board,'backlog',kind);if(!fs.existsSync(d))continue;
  for(const f of fs.readdirSync(d).filter(f=>f.endsWith('.md')).sort()){h.update(kind+'/'+f);h.update(fs.readFileSync(path.join(d,f)));}
}return h.digest('hex');}
function items(p){
  if(p.automatic&&!fs.existsSync(path.join(p.board,'backlog/config.yml')))return [];
  return [...ownership.readItems(p,'task'),...ownership.readItems(p,'draft')];
}
function stepsFromPlan(plan){
  const lines=String(plan||'').trim().split(/\r?\n/).filter(Boolean);
  const steps=lines.map(line=>line.match(/^\d+\. \[([ xX])\] (.+)$/));
  return steps.length&&steps.every(Boolean)?steps.map(step=>({done:step[1]!==' ',text:step[2]})):[];
}
function destinationThread(item,board){
  const isId=id=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
  const assigned=ownership.owner(item);
  if(isId(assigned))return assigned;
  if(board.id==='work')return null;
  for(const reference of item.references||[]){
    if(typeof reference!=='string')continue;
    const match=/^codex:\/\/threads\/([^/?#]+)(?:[?#].*)?$/i.exec(reference);
    if(isId(match?.[1]))return match[1];
  }
  return isId(board.sourceThread)?board.sourceThread:null;
}
function nextAction(item){
  if(item.next_action)return item.next_action;
  if(!item.labels?.includes('等待用户'))return;
  const lead=(item.description||'').split(/(?:^|\n)#{2,3}\s/)[0];
  const clause=lead.split(/[。；\n]/).map(s=>s.trim()).map(s=>
    s.match(/(?:^|，)((?:下一步|待确认|先确认|先核用户|待用户|等待用户|仍需用户|等用户|等待重新|需要新电脑|下次明确).*)$/)?.[1]
  ).find(Boolean);
  return clause&&clause.length<=180?clause:undefined;
}
const withSteps=item=>({...item,steps:stepsFromPlan(item.implementationPlan),nextAction:nextAction(item)});
async function state(p){
  const before=revision(p), list=items(p);
  if(revision(p)!==before)throw fail('清单正在更新，请刷新。',409);
  const rows=list.map(item=>withSteps({...item,jumpThreadId:destinationThread(item,p)}));
  return {project:{id:p.id,name:p.name,nativeProjectId:p.nativeProjectId},items:rows,revision:before};
}
// A conversation view retains the source board and revision for each editable row.
async function threadState(home,thread) {
  directory.check(home,thread);
  const view=await state(home);
  const visible=item=>ownership.owner(item)?ownership.owner(item)===thread:true;
  view.items=view.items.filter(visible).map(item=>({...item,sourceRevision:view.revision}));
  for(const source of projects){
    if(source.id===home.id || !ownership.mentions(source,thread))continue;
    const remote=await state(source);
    const assigned=remote.items.filter(item=>ownership.owner(item)===thread);
    if(source.id==='work')assigned.sort((a,b)=>(a.work_order??Infinity)-(b.work_order??Infinity)||a.ordinal-b.ordinal);
    for(const item of assigned){
      view.items.push({...item,id:source.id+'/'+item.id,sourceRevision:remote.revision});
    }
  }
  view.sharedBoard=targets.filter(t=>t.board===home.id).length>1;
  return roadmap.project(view,thread,home.id);
}
function rowTarget(home,key){
  const match=/^(?:([a-z0-9-]+)\/)?((?:TASK|DRAFT)-[0-9]+(?:\.[0-9]+)*)$/.exec(key);
  const source=match&&(match[1]?projects.find(p=>p.id===match[1]):home);
  if(!source)throw fail('事项来源无效。');
  return {source,id:match[2]};
}
function assertVisible(home,source,item,thread){
  const owner=ownership.owner(item);
  if(owner?owner!==thread:source.id!==home.id)throw fail('事项归属已变化，请刷新。',409);
}
async function threadDetail(home,thread,key){
  directory.check(home,thread);
  const {source,id}=rowTarget(home,key);
  const item=await detail(source,id);
  assertVisible(home,source,item,thread);
  return {...item,id:key,availableTargets:availableTargets(),jumpThreadId:destinationThread(item,source)};
}
async function threadAction(home,thread,body){
  directory.check(home,thread);
  if(body.roadmap!==undefined&&body.id?.includes('/'))throw fail('请从原清单设置层级。');
  const {source,id}=body.action==='create'?{source:home}:rowTarget(home,body.id);
  await mutate(source,{...body,id},{sourceThread:thread,home});
  return threadState(home,thread);
}
async function detail(p,id){
  const kind=typeof id==='string'&&id.startsWith('DRAFT-')?'draft':'task';
  const item=ownership.readItems(p,kind).find(item=>item.id===id);
  if(!item)throw fail('这条记录已变更或不存在，请刷新。',404);
  return withSteps(item);
}
async function overview(){
  const available=availableTargets();
  const active=new Set(available?.map(t=>t.id));
  const activeBoards=new Set(available?.map(t=>t.board));
  const boards=await Promise.all(Array.from({length:Math.min(4,projects.length)},async(_,lane)=>{
    const rows=[];
    for(let i=lane;i<projects.length;i+=4){
      const p=projects[i];
      try{
        const baseRevision=revision(p);
        const tasks=items(p);
        if(!Array.isArray(tasks)||revision(p)!==baseRevision)throw fail('事项正在变更，请刷新。');
        rows.push({items:tasks.filter(t=>!t.archived).map(t=>({
          board:p.id,projectName:p.name,workGroup:t.work_group,workOrder:t.work_order,workArea:t.work_area,workHidden:t.work_hidden,workReview:!!(t.work_proposal||t.work_removed&&!t.work_ack),id:t.id,title:t.title,kind:t.kind,status:t.status,labels:t.labels||[],
          needsOwner:available!==null&&(ownership.owner(t)?!active.has(ownership.owner(t)):!activeBoards.has(p.id)),
          inactiveTarget:available!==null&&!active.has(destinationThread(t,p)),waitFor:t.wait_for,
          jumpThreadId:destinationThread(t,p),
          cardVersion:t.cardVersion,nextAction:nextAction(t),
          priority:t.priority,steps:stepsFromPlan(t.implementationPlan),updatedAt:t.updatedAt||t.updatedDate||t.createdAt||t.createdDate,dueDate:t.dueDate,revision:baseRevision
        }))});
      }catch{rows.push({unavailable:p.name});}
    }
    return rows;
  }));
  const results=boards.flat();
  const all=results.flatMap(x=>x.items||[]);
  const work=projects.find(p=>p.id==='work');
  return {workSync:workReader?.state,workRevision:work&&revision(work),projectCount:projects.length,items:all.filter(c=>c.kind==='task'),ideas:all.filter(c=>c.kind==='draft'),
    targetsKnown:available!==null,unavailable:results.flatMap(x=>x.unavailable?[x.unavailable]:[])};
}
function overviewTarget(board,id){
  const p=projects.find(entry=>entry.id===board);
  if(!p||typeof id!=='string'||!/^(?:TASK|DRAFT)-[0-9]+(?:\.[0-9]+)*$/.test(id))throw fail('项目或待办编号无效。',404);
  return p;
}
async function resolveJump(home,thread,{board,key,expectedRevision}){
  const {source,id}=home?rowTarget(home,key):{source:overviewTarget(board,key),id:key};
  if(revision(source)!==expectedRevision)throw fail('事项归属可能有更新，请刷新后再跳转。',409);
  const item=await detail(source,id);
  if(revision(source)!==expectedRevision)throw fail('事项归属刚刚更新，请刷新后再跳转。',409);
  if(home)assertVisible(home,source,item,thread);
  return destinationThread(item,source);
}
async function overviewDetail(board,id){
  const p=overviewTarget(board,id);
  const item=await detail(p,id);
  return {...item,board,id,projectName:p.name,availableTargets:availableTargets(),jumpThreadId:destinationThread(item,p)};
}
async function overviewAction(body){
  if(!body||typeof body!=='object'||Array.isArray(body))throw fail('总待办操作无效。');
  if(body.action==='createWork'){
    if(body.board!=='work'||Object.keys(body).some(k=>!['board','revision','action','title','group','targetThread'].includes(k)))
      throw fail('工作事项参数无效。');
    const board=project('work');
    await mutate(board,{action:'create',kind:'task',title:body.title,revision:body.revision},{work:{group:body.group,target:body.targetThread}});
    return {board:'work',created:true};
  }
  const fields=new Map([['resolveWork',['choice']],['work',['included']],['assign',['targetThread']],['share',[]],['promote',[]],['cancel',[]],['steps',['steps']],['complete',[]],['reopen',[]],['move',['horizon']],['important',['important']],['edit',['title','description','waitFor','nextAction','workGroup']]]);
  const allowed=fields.get(body.action);
  if(!allowed||Object.keys(body).some(k=>!['board','id','action','revision','cardVersion',...allowed].includes(k))||typeof body.revision!=='string'||!/^[a-f0-9]{64}$/.test(body.revision))throw fail('总待办操作无效。');
  const {board,...change}=body;
  const p=overviewTarget(board,change.id);
  await mutate(p,change);
  return {board:p.id,id:change.id};
}
const queues=new Map();
function serialize(p,fn){const prior=queues.get(p.id)||Promise.resolve();const next=prior.catch(()=>{}).then(fn);queues.set(p.id,next);return next;}
function text(v,max=600){if(typeof v!=='string'||!v.trim()||v.length>max||v.includes('\0'))throw fail('请填写有效文字。');return v.trim();}
function horizonArgs(labels,horizon){if(!['近期','远期','待排期'].includes(horizon))throw fail('安排只能是近期、远期或待排期。');return [...labels.filter(x=>!['近期','远期','待排期'].includes(x)),horizon];}
// Independently launched writers share an OS-released SQLite lock; all card data stays in Markdown.
async function withBoardWriter(p,fn){
  const {DatabaseSync}=require('node:sqlite');
  if(!fs.existsSync(path.join(p.board,'backlog/config.yml')))throw fail('清单目录不可用。',503);
  const dir=path.join(p.board,'backlog/.locks');
  fs.mkdirSync(dir,{recursive:true});
  const mutex=new DatabaseSync(path.join(dir,'project-notes-writer.sqlite'),{timeout:1500});
  try{
    try{mutex.exec('BEGIN IMMEDIATE');}catch{throw fail('清单正在被其他入口保存，请稍后再试。',409);}
    return await fn();
  }finally{mutex.close();}
}
async function mutate(p,body,context={}){
  if(p.automatic){
    directory.check(p,p.sourceThread);
    if(body.action==='create'){
      if(context.sourceThread!==p.sourceThread||context.home?.id!==p.id||body.revision!==revision(p))throw fail('请从当前对话重新核对清单。',409);
      text(body.title,200);
      directory.ensure(p);
    }
  }
  return serialize(p,()=>withBoardWriter(p,async()=>{
  directory.check(p,p.sourceThread);
  if(context.home)directory.check(context.home,context.sourceThread);
  if(typeof body.revision!=='string'||!/^[a-f0-9]{64}$/.test(body.revision))throw fail('缺少有效清单版本，请刷新后再操作。',409);
  if(body.roadmap!==undefined&&(!context.home||context.home.id!==p.id||!['create','edit'].includes(body.action)||body.horizon!==undefined))
    throw fail('请从负责对话编辑目标与阶段。');
  const boardRevision=revision(p);
  const canRebase=typeof body.cardVersion==='string'&&['edit','steps','complete','reopen','move','important'].includes(body.action);
  if(body.revision!==boardRevision&&!canRebase)throw fail('记录刚刚有更新，请刷新后再操作。',409);
  if(body.action==='create'){
    const title=text(body.title,200);const kind=body.kind==='draft'?'draft':'task';
    const sourceThread=context.sourceThread||p.sourceThread;
    if(p.id!=='work'&&(typeof sourceThread!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sourceThread)))throw fail('清单没有有效的来源对话。');
    const fields={title,status:kind==='draft'?'Draft':'待办',labels:[kind==='draft'?'灵感':body.horizon==='远期'?'远期':'近期'],
      references:sourceThread?['codex://threads/'+sourceThread]:[]};
    if(context.work){
      if(p.id!=='work'||kind!=='task')throw fail('请在工作栏新增。');
      const {target,group,order,area,source,sourceId,review}=context.work;
      if(sourceId&&items(p).some(r=>r.work_source===sourceId))return {duplicate:true};
      if(target){
        if(!resolveThreadBoard(target)||!targets.some(t=>t.id===target))throw fail('关联目标已不可用，请重新核对。',409);
        fields.labels.push('thread-owner-'+target);
      }
      if(group)fields.work_group=text(group,60);
      if(Number.isFinite(order))fields.work_order=order;
      if(area)fields.work_area=text(area,60);
      if(sourceId){
        fields.work_source=sourceId;
        Object.assign(fields,workFile.metadata(context.work),{work_last_title:title});
      }
      if(source)fields.references.push(source);
      if(review){fields.labels.push('等待用户');fields.wait_for='等待用户';fields.next_action=text(review,350);}
    }
    if(context.sourceThread)fields.labels.push('thread-owner-'+sourceThread);
    if(context.captureId){
      const existing=items(p).find(c=>c.capture_id===context.captureId||
        (c.title.trim()===title&&c.kind===kind&&destinationThread(c,p)===sourceThread&&
          !['已完成','已取消'].includes(c.status)));
      if(existing)return {duplicate:true,id:existing.id};
      fields.capture_id=context.captureId;
      if(context.review)fields.labels.push('待核实');
      if(context.condition){
        fields.labels.push('待外部条件');
        fields.wait_for='待外部条件';
        fields.next_action=title;
      }
    }
    if(context.eventReference)fields.references.push(context.eventReference);
    if(body.roadmap!==undefined)fields.labels=roadmap.edits(p,items(p),context.sourceThread,body,null,fields.labels);
    const description=body.description?text(body.description,12000):'';
    ownership.create(p,kind,fields,description,body.revision,revision);
  }else{
    if(!/^(TASK|DRAFT)-[0-9]+(?:\.[0-9]+)*$/.test(body.id||''))throw fail('记录编号无效。');
    const current=await detail(p,body.id);
    if(body.cardVersion!==undefined&&body.cardVersion!==current.cardVersion)throw fail('这条事项已有更新，已保留你的输入。请核对最新内容。',409);
    if(boardRevision!==revision(p))throw fail('清单正在更新，请刷新后再操作。',409);
    body={...body,revision:boardRevision};
    if(context.home)assertVisible(context.home,p,current,context.sourceThread);
    if(['assign','share','move','reopen'].includes(body.action)||body.horizon!==undefined)
      roadmap.guardChange(items(p),current,body);
    if(context.workPatch){
      if(p.id!=='work'||!current.work_source)throw fail('来源无效。');
      ownership.rewrite(p,current.id,context.workPatch,{},body.revision,revision);
    }else if(body.action==='resolveWork'){
      if(p.id!=='work'||!current.work_source||!body.cardVersion||!['text','keep'].includes(body.choice)||
         !(current.work_proposal||current.work_removed&&!current.work_ack))throw fail('原卡已变化，请刷新核对。');
      const use=body.choice==='text';
      if(use&&(!current.work_proposal||current.work_removed))throw fail('当前原文没有可用修改。');
      const title=use?text(current.work_proposal,200):current.title;
      ownership.rewrite(p,current.id,{title,work_last_title:title,work_proposal:'',work_ack:true},{},body.revision,revision);
    }else if(context.eventUpdate){
      const update=context.eventUpdate;
      if(current.last_event===update.eventId)return {duplicate:true};
      if(destinationThread(current,p)!==context.sourceThread)throw fail('只能更新当前负责对话的原条。',409);
      const fields={last_event:update.eventId,last_turn:update.turnId};
      const sections={NOTES:[current.implementationNotes,update.evidence].filter(Boolean).join('\n\n')};
      if(update.title)fields.title=text(update.title,200);
      if(update.stepTexts){
        if(current.kind!=='task'||(current.implementationPlan&&!current.steps.length))throw fail('原计划需人工核对。',409);
        const pending=update.stepTexts.filter(line=>!current.steps.some(s=>s.text===line));
        const all=[...current.steps,...pending.map(line=>({text:line,done:false}))];
        if(all.length>50)throw fail('步骤过多，请分批核对。',409);
        sections.PLAN=all.map((step,index)=>(index+1)+'. ['+(step.done?'x':' ')+'] '+text(step.text,200)).join('\n');
      }
      if(update.status)fields.status=update.status;
      if(update.waitFor!==undefined){
        fields.labels=current.labels.filter(label=>!['等待用户','等待其他对话','暂缓','待外部条件','执行异常'].includes(label));
        if(update.waitFor)fields.labels.push(update.waitFor);
        fields.wait_for=update.waitFor;
        fields.next_action=update.nextAction||'';
      }
      ownership.rewrite(p,current.id,fields,sections,body.revision,revision);
    }else if(body.action==='assign'||body.action==='share'){
      if(body.action==='assign'&&typeof body.targetThread!=='string')throw fail('请选择有效的目标对话。');
      if(body.action==='assign'&&targets.find(t=>t.id===body.targetThread)?.automatic&&!resolveThreadBoard(body.targetThread))throw fail('目标对话已变化。',409);
      ownership.assign(p,current.id,body.action==='share'?null:body.targetThread,body.revision,revision,targets);
    }else if(body.action==='steps'){
      if(current.kind!=='task'||current.status==='已完成')throw fail('只能编辑未完成待办的执行步骤。');
      if(current.implementationPlan&&!current.steps.length)throw fail('原计划为自由文本，请在原文件中编辑。',409);
      const steps=body.steps;
      if(!Array.isArray(steps)||steps.length<1||steps.length>50)throw fail('请填写 1 至 50 个步骤。');
      const plan=steps.map((step,index)=>{
        if(typeof step?.done!=='boolean'||typeof step.text!=='string'||/[\r\n]/.test(step.text)||step.text.includes('<!--'))throw fail('步骤格式无效。');
        return (index+1)+'. ['+(step.done?'x':' ')+'] '+text(step.text,200);
      }).join('\n');
      const sections={PLAN:plan};
      if(context.stepEvidence)sections.NOTES=[current.implementationNotes,context.stepEvidence].filter(Boolean).join('\n\n');
      ownership.rewrite(p,current.id,{},sections,body.revision,revision);
    }else if(body.action==='complete'||body.action==='reopen'||body.action==='cancel'){
      if(current.kind!=='task')throw fail('灵感还不是正式待办，不能直接完成。');
      const closed=['已完成','已取消'].includes(current.status);
      if(closed!==(body.action==='reopen'))throw fail('事项已是该状态，请刷新。',409);
      const nextStatus={complete:'已完成',reopen:'待办',cancel:'已取消'}[body.action];
      const sections=context.stepEvidence?{NOTES:[current.implementationNotes,context.stepEvidence].filter(Boolean).join('\n\n')}:{};
      ownership.rewrite(p,current.id,{status:nextStatus},sections,body.revision,revision);
    }else if(body.action==='move'){
      if(current.kind!=='task'||current.status==='已完成')throw fail('只有未完成待办可以移动分类。',409);
      const labels=horizonArgs(current.labels,body.horizon);
      if(labels.join(',')!==current.labels.join(','))ownership.rewrite(p,current.id,{labels},{},body.revision,revision);
    }else if(body.action==='work'){
      if(current.kind!=='task'||typeof body.included!=='boolean'||!body.cardVersion)throw fail('请核对原工作卡。');
      const fields=p.id==='work'?{work_hidden:!body.included}:
        {labels:body.included?[...new Set([...current.labels,'工作'])]:current.labels.filter(t=>t!=='工作')};
      ownership.rewrite(p,current.id,fields,{},body.revision,revision);
    }else if(body.action==='important'){
      if(current.kind!=='task'||current.status==='已完成'||typeof body.important!=='boolean')throw fail('只有未完成待办可以标记重要。',409);
      const labels=current.labels;
      if(body.important!==labels.includes('重要')){
        const next=body.important?[...labels,'重要']:labels.filter(label=>label!=='重要');
        ownership.rewrite(p,current.id,{labels:next},{},body.revision,revision);
      }
    }else if(body.action==='edit'){
      const fields={title:text(body.title,200)},sections={};
      if(body.workGroup!==undefined){
        if(current.kind!=='task'||p.id!=='work'&&!current.labels.includes('工作')||!body.cardVersion)throw fail('原事项未加入工作。');
        fields.work_group=body.workGroup===''?'':text(body.workGroup,60);
      }
      if(body.description!==undefined){
        if(typeof body.description!=='string'||body.description.length>12000||body.description.includes('\0'))throw fail('说明过长或包含无效字符。');
        if(body.description!==current.description)sections.DESCRIPTION=body.description;
      }
      if(current.kind==='task'&&body.horizon!==undefined)fields.labels=horizonArgs(current.labels,body.horizon);
      if(body.roadmap!==undefined)fields.labels=roadmap.edits(p,items(p),context.sourceThread,body,current,current.labels);
      if(body.waitFor==='暂缓'&&!body.nextAction?.trim())throw fail('请填写恢复条件或下次复核时间。');
      if(body.waitFor!==undefined||body.nextAction!==undefined){
        if(current.kind!=='task'||!['','等待用户','等待其他对话','待外部条件','执行异常','暂缓'].includes(body.waitFor))throw fail('请选择等待原因。');
        const labels=(fields.labels||current.labels).filter(v=>!['等待用户','等待其他对话','待外部条件','执行异常','暂缓'].includes(v));
        if(body.waitFor)labels.push(body.waitFor);
        fields.labels=labels;
        fields.wait_for=body.waitFor;
        fields.next_action=body.nextAction?text(body.nextAction,350):'';
      }
      ownership.rewrite(p,current.id,fields,sections,body.revision,revision);
    }else if(body.action==='promote'){
      if(current.kind!=='draft')throw fail('这条已是待办，未重复转入。',409);
      const labels=horizonArgs(current.labels.filter(label=>label!=='灵感'),'近期');
      ownership.promote(p,current,labels,body.revision,revision);
    }else throw fail('不支持这个操作。');
  }
  return context.home?undefined:state(p);
}));}
function json(res,code,data){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
async function body(req){const chunks=[];let size=0;for await(const b of req){size+=b.length;if(size>32768)throw fail('内容太长。',413);chunks.push(b);}try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw fail('请求格式无效。');}}
function watchCards(boards,onChange){
  const watchers=new Map();
  function refresh(initial=false){
    const seen=new Set();
    for(const board of boards){
    for(const folder of ['tasks','drafts']){
      const dir=path.join(board.board,'backlog',folder);
      if(!fs.existsSync(dir))continue;
      seen.add(dir);
      if(watchers.has(dir))continue;
      if(!initial)onChange({board:board.id,id:null});
      const watcher=fs.watch(dir,{persistent:false},(_event,filename)=>{
        if(filename&&!filename.endsWith('.md'))return;
        const match=/^((?:task|draft)-\d+(?:\.\d+)*) - /i.exec(filename||'');
        onChange({board:board.id,id:match?.[1].toUpperCase()||null});
      });
      watcher.on('error',()=>{watcher.close();watchers.delete(dir);onChange({board:board.id,id:null});});
      watchers.set(dir,watcher);
    }
    }
    for(const [key,w] of watchers)if(!seen.has(key)){w.close();watchers.delete(key);}
  }
  refresh(true);
  const stop=()=>{watchers.forEach(w=>w.close());watchers.clear();};
  stop.refresh=refresh;
  return stop;
}
function watchWorkFile(changed){
  const board=projects.find(p=>p.id==='work');
  const file=board&&path.join(board.board,'text-link.json');
  if(!file||!fs.existsSync(file))return;
  const config=JSON.parse(fs.readFileSync(file,'utf8'));
  workReader=workFile.createSync({state,mutate,revision,resolveThreadBoard,changed},board,config);
  return workReader;
}
module.exports={watchWorkFile,refreshTargets,resolveThreadBoard,directory,watchCards,resolveJump,threadState,threadDetail,threadAction,targets,projects,state,detail,mutate,revision,overview,overviewDetail,overviewAction};
