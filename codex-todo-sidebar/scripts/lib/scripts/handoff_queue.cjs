'use strict';
// Standalone local receipt ledger. Enqueue does not execute a card or send any message.
const path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto');
const profile=require('./profile.cjs');
const dbPath=path.join(profile.runtime,'queue.sqlite');
const db=new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS handoffs(seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,target TEXT NOT NULL,origin_card TEXT NOT NULL,card_version TEXT NOT NULL,title TEXT NOT NULL,state TEXT NOT NULL,notice TEXT NOT NULL,first_action TEXT,enqueued_at TEXT NOT NULL,claimed_at TEXT,completed_at TEXT,result TEXT); CREATE UNIQUE INDEX IF NOT EXISTS unique_open ON handoffs(target,origin_card) WHERE state IN ('waiting','running');");
function revision(){return db.prepare('PRAGMA data_version').get().data_version;}
const rows=thread=>db.prepare("SELECT * FROM handoffs WHERE target=? ORDER BY CASE state WHEN 'running' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END,seq").all(thread);
async function eligible(target,id,version){
 const api=require('../work/backlog-pilot/light/server.cjs');
 const home=api.resolveThreadBoard(target);
 if(!home)throw Error('没有可核对的当前清单。');
 const state=await api.threadState(home,target);
 const card=state.items.find(x=>x.id===id);
 if(!card||card.kind!=='task'||card.cardVersion!==version||card.jumpThreadId!==target||!['待办','To Do','进行中'].includes(card.status))throw Error('原卡或归属已变更，请重新核对。');
 require('../work/backlog-pilot/light/roadmap.cjs').assertReady(state.items,card);
 if((card.dependencies||[]).some(key=>!state.items.some(i=>i.id===key&&i.status==='已完成')))throw Error('尚有未核实的前置事项。');
 return {key:card.id.includes('/')?card.id:home.id+'/'+card.id,title:card.title};
}
async function queueCard(home,target,body){
 const checked=await eligible(target,body.id,body.cardVersion);
 const id=randomUUID();
 const added=db.prepare("INSERT OR IGNORE INTO handoffs(id,target,origin_card,card_version,title,state,notice,enqueued_at) VALUES(?,?,?,?,?,'waiting','queued',?)")
   .run(id,target,checked.key,body.cardVersion,checked.title,new Date().toISOString()).changes;
 if(added)return {id};
 const old=db.prepare("SELECT id,card_version FROM handoffs WHERE target=? AND origin_card=? AND state IN ('running','waiting')").get(target,checked.key);
 if(old?.card_version!==body.cardVersion)throw Error('同一原卡有旧版在途，先核旧单。');
 return {id:old.id,duplicate:true};
}
async function update(thread,op,id,evidence){
 const row=rows(thread).find(t=>t.id===id);
 if(!row)throw Error('执行单不属于当前对话。');
 if(op==='start'){
   if(!evidence?.trim()||evidence.length>1000)throw Error('请提供实际开工依据。');
   if(row.state!=='waiting')throw Error('当前执行单不能重复领取。');
   const home=require('../work/backlog-pilot/light/server.cjs').resolveThreadBoard(thread);
   if(!home)throw Error('当前对话不可用。');
   const key=row.origin_card.startsWith(home.id+'/')?row.origin_card.slice(home.id.length+1):row.origin_card;
   await eligible(thread,key,row.card_version);
   const at=new Date().toISOString();
   if(!db.prepare("UPDATE handoffs SET state='running',notice='received',claimed_at=?,first_action=? WHERE target=? AND id=? AND state='waiting' AND NOT EXISTS(SELECT 1 FROM handoffs WHERE target=? AND state='running')").run(at,JSON.stringify({at,evidence}),thread,id,thread).changes)throw Error('已有执行单在途，先核对原单。');
 }else{
   if(!['done','cancel'].includes(op)||!evidence?.trim()||evidence.length>1000)throw Error('需要本次结果依据或取消原因。');
   if(op==='done'&&row.state!=='running'||!['waiting','running'].includes(row.state))throw Error('执行单状态不允许。');
   if(!db.prepare('UPDATE handoffs SET state=?,completed_at=?,result=? WHERE target=? AND id=? AND state=?')
      .run(op==='done'?'done':'cancelled',new Date().toISOString(),evidence,thread,id,row.state).changes)throw Error('执行单已更新。');
 }
 return {id,state:rows(thread).find(r=>r.id===id).state};
}
function executionForPanel(thread){
 return rows(thread).filter(r=>r.state!=='cancelled').map(r=>({id:r.id,target:thread,title:r.title,phase:r.state,state:r.state,notice:r.notice,
   displayStatus:({running:'正在做',waiting:'排队中',done:'已做完'})[r.state],enqueuedAt:r.enqueued_at,claimedAt:r.claimed_at,completedAt:r.completed_at,completionEvidence:r.result}));
}
function context(thread,turns,targets){
 const current=turns[0],observed={turnId:current?.turn,phase:current?.phase||'unknown'};
 if(current?.phase==='active'&&current.actionAt)observed.nativeWork={input:{turnId:current.turn,title:current.title},action:{at:current.actionAt}};
 return {thread,records:rows(thread).filter(r=>['running','waiting'].includes(r.state)).map(r=>({...r,source:thread})),agenda:{},observed,turns,names:new Map(targets.map(t=>[t.id,t.title]))};
}
module.exports={dbPath,queueCard,context,update,executionForPanel,revision,rows};