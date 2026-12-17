'use strict';
// A projection on the original board. Only the management entry records reads.
const path=require('node:path');
const sharedPath=path.resolve(__dirname,'../../../scripts/loop_roadmap.cjs');
const task=/^TASK-\d+(?:\.\d+)*$/;
const closed=c=>['已完成','已取消'].includes(c.status);
const owns=(item,thread)=>{
  const owners=item.labels.filter(v=>v.startsWith('thread-owner-'));
  if(owners.length)return owners.length===1&&owners[0]==='thread-owner-'+thread;
  const refs=new Set((item.references||[]).map(r=>typeof r==='string'&&r.match(/^codex:\/\/threads\/([^?#/]+)(?:[?#].*)?$/)?.[1]).filter(Boolean));
  return refs.size===1&&refs.has(thread);
};
function level(c){
  return ['本期目标','中期','远期','待排期'].find(v=>c.labels.includes(v))||'近期';
}
const linked=c=>c.labels.some(v=>v.startsWith('上级-'));
const fail=message=>{throw Object.assign(Error(message),{status:409});};
function scoped(c,thread){
  return c.kind==='task'&&task.test(c.id)&&owns(c,thread)&&!c.archived;
}
function receipt(board,thread){
  try{
    const r=require(sharedPath).readReceipt(board,thread);
    return r&&r.board===board&&r.thread===thread&&r.version&&Number.isFinite(Date.parse(r.at))?
      {board,thread,version:r.version,at:r.at,phase:r.phase}:null;
  }catch{return null;}
}
function project(view,thread,board){
  const local=view.items.filter(item=>scoped(item,thread));
  for(const row of local)row.directionOwner=true;
  try{
    const plan=require(sharedPath).summarize(local,thread,board);
    if(plan?.thread!==thread||plan.board!==board||!plan.version)throw Error('身份不符');
    view.roadmap={...plan,receipt:receipt(board,thread)};
  }catch{view.roadmap={board,thread,unavailable:true};}
  return view;
}
function edits(board,rows,thread,body,current,labels){
  const v=body.roadmap;
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['board','thread','level','parent','parentVersion'].includes(k))||
    !thread||v.thread!==thread||v.board!==board.id||!['本期目标','中期','近期','远期','待排期'].includes(v.level)||
    (current?(!scoped(current,thread)||!body.cardVersion):body.kind!=='task'))
    fail('请在原清单的负责对话里调整层级。');
  const same=rows.filter(r=>scoped(r,thread));
  const others=same.filter(r=>r.id!==current?.id);
  if(current&&closed(current))fail('已结束事项请先恢复。');
  if(current&&level(current)!==v.level&&others.some(r=>r.labels.includes('上级-'+current.id)))
    fail('请先调整原卡的下级归属，保留原有层级。');
  if(v.level==='本期目标'&&others.some(r=>!closed(r)&&r.labels.includes('本期目标')))
    fail('本对话已有本期目标，请直接编辑原目标。');
  if(v.parent){
    const parent=others.filter(r=>r.id===v.parent);
    const required=v.level==='中期'?'本期目标':v.level==='近期'?'中期':null;
    if(!required||!task.test(v.parent)||parent.length!==1||closed(parent[0])||level(parent[0])!==required||
      !v.parentVersion||parent[0].cardVersion!==v.parentVersion)
      fail('上级卡已变化或归属不符，请刷新后重新选择。');
    if(required==='中期'){
      const ancestor=parent[0].labels.filter(t=>t.startsWith('上级-'));
      if(ancestor.length!==1||!same.some(r=>r.id!==current?.id&&'上级-'+r.id===ancestor[0]&&level(r)==='本期目标'&&!closed(r)))
        fail('上级阶段没有可用的本期目标，请先核对阶段。');
    }
  }else if(v.level==='中期'||v.parentVersion)fail('请为阶段选择本对话的本期目标。');
  const retained=labels.filter(x=>!['近期','远期','待排期','中期','本期目标'].includes(x)&&!x.startsWith('上级-'));
  return [...retained,v.level,...(v.level==='本期目标'&&labels.includes('远期')?['远期']:[]),...(v.parent?['上级-'+v.parent]:[])];
}
function guardChange(rows,card,body){
  const family=rows.filter(other=>other.labels.includes('上级-'+card.id));
  const relation=linked(card)||family.length;
  if(['assign','share'].includes(body.action)&&relation)
    fail('当前卡有关联层级。请先在负责对话中解除上下级关联，再迁移。');
  if((body.action==='move'||body.horizon!==undefined)&&
    (relation||card.labels.some(v=>['本期目标','中期'].includes(v))))
    fail('请用「编辑事项」调整层级，避免丢失关联。');
  if(body.action==='reopen'&&level(card)==='本期目标'){
    const owner=card.labels.find(v=>v.startsWith('thread-owner-'))?.slice(13)||
      card.references?.find(r=>r.startsWith('codex://threads/'))?.slice(16).split(/[?#]/)[0];
    if(owner&&rows.some(r=>r.id!==card.id&&scoped(r,owner)&&!closed(r)&&level(r)==='本期目标'))
      fail('请先核对本对话现行目标。');
  }
}
function assertReady(items,item){
  const seen=new Set();
  for(let c=item;c;){
    if(seen.has(c.id)||closed(c)||c.wait_for||c.labels.some(v=>['等待用户','等待其他对话','待外部条件','执行异常','暂缓','待核实'].includes(v)))
      fail('当前事项或上级仍在等待，请先核对。');
    seen.add(c.id);
    if(!linked(c))break;
    const links=c.labels.filter(t=>t.startsWith('上级-'));
    c=links.length===1&&items.find(r=>r.directionOwner&&'上级-'+r.id===links[0]);
    if(!c)fail('暂时无法核对上级，请先确认关联。');
  }
}
module.exports={project,receipt,edits,guardChange,assertReady};
