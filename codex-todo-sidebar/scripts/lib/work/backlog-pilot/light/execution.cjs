'use strict';
const fs = require('node:fs');
const {DatabaseSync} = require('node:sqlite');

function queueLinks(file, thread, card) {
  if (!fs.existsSync(file)) return [];
  const db = new DatabaseSync(file, {readOnly:true,timeout:350});
  try {
    const select = 'SELECT id,origin_card,card_version,state,notice,result,completed_at,first_action FROM handoffs ';
    if (card) return db.prepare(select+'WHERE origin_card=? ORDER BY seq DESC LIMIT 8').all(card);
    return db.prepare(select+'WHERE target=? AND origin_card IS NOT NULL').all(thread);
  } finally { db.close(); }
}

function display(row) {
  if (row.displayStatus==='已做完') return row;
  const stage=row.activity?.stage;
  const pending={
    native_reply_observed:'已答复 · 待验收',consumed:'已收 · 待核对',claimed:'已领 · 待开工',consumed_unclaimed:'已收 · 待领取',receiver_active:'已收 · 原对话正在忙',
    native_queued:'已入队 · 待收件',desktop_accepted:'已受理 · 待收件',desktop_pending:'已备妥 · 待发送',
    needs_input:'等待用户',reported_waiting_review:'待验收',reported_shelved:'暂缓',held:'暂缓',
    desktop_not_sent:'未送达',not_sent:'未送达',host_blocked:'宿主阻止发送',
    interrupted:'原回合已中断',desktop_unknown:'发送结果待核',unknown:'发送结果待核'
  };
  const problem=['desktop_not_sent','not_sent','host_blocked','interrupted','desktop_unknown','unknown'].includes(stage)
    || !!row.activity?.failure;
  const caption=pending[stage]||(problem?'执行异常':null);
  if (!caption) return row;
  return {...row,displayStatus:problem?'需处理':'排队中',caption};
}

async function forChat(queue, backend, thread) {
  const rows=await queue.executionForPanel(thread);
  const links=new Map(queueLinks(queue.dbPath,thread).map(r=>[r.id,r]));
  const boards=new Map();
  const native=rows.find(row=>row.turnId&&row.phase==='active_turn');
  if(native){
    const home=backend.projects.find(p=>p.id===backend.targets.find(t=>t.id===thread)?.board);
    if(home){
      const snapshot=await backend.threadState(home,thread).catch(()=>null);
      const matches=snapshot?.items.filter(item=>item.last_turn===native.turnId)||[];
      if(matches.length===1){
        const item=matches[0];
        links.set(native.id,{origin_card:item.id.includes('/')?item.id:home.id+'/'+item.id,card_version:item.cardVersion});
      }
    }
  }
  return Promise.all(rows.map(async original=>{
    const row=display(original);
    const link=links.get(row.id);
    if (!link) return row;
    const [name,id]=link.origin_card.split('/');
    const board=backend.projects.find(p=>p.id===name);
    if (!boards.has(name) && board) boards.set(name,backend.state(board).catch(()=>null));
    const current=(await boards.get(name))?.items.find(item=>item.id===id);
    const steps=current?.steps||[];
    const next=steps.find(step=>!step.done);
    const lines=['原待办 · '+link.origin_card,(row.phase==='active_turn'?'当前回合 · ':'执行单 · ')+row.id];
    if (current) {
      lines.push('原卡状态 · '+current.status);
      if (next) lines.push('下一步 · '+next.text);
      if (link.card_version!==current.cardVersion) lines.push('原卡有更新，按最新内容核对。');
    } else lines.push('原卡暂不可读');
    return {...row,title:row.phase==='active_turn'&&current?current.title:row.title,originCard:link.origin_card,originVersion:link.card_version,detailLines:lines,
      progress:steps.length?steps.filter(s=>s.done).length+'/'+steps.length:null};
  }));
}

function detailWithReceipts(queue, card, home) {
  const key=card.id.includes('/')?card.id:home+'/'+card.id;
  try {
    const receipts=queueLinks(queue.dbPath,null,key).map(row=>({
      id:row.id,version:row.card_version,
      status:row.state==='done'?'已做完':row.state==='cancelled'?'已取消':
        ['not_sent','desktop_not_sent'].includes(row.notice)?'未送达':
        row.state==='held'?'暂缓':row.first_action?'已开工':row.state==='running'?'待开工':'排队中',
      evidence:row.state==='done'?row.result:null
    }));
    return {...card,receipts};
  } catch { return {...card,receiptError:'执行记录暂不可读'}; }
}
module.exports={forChat,detailWithReceipts,display};
