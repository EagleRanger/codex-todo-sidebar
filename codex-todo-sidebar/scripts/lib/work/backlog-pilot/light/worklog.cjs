'use strict';
const fs=require('node:fs');
const path=require('node:path');
// Display labels from the native sidebar. They never grant a board binding.
const peerNames={};
function day(at){return new Date(Date.parse(at)+8*3600000).toISOString().slice(0,10);}
function clean(text,limit=145){
  const line=String(text||'').replace(/^[。 ，,]+/u,'').replace(/:codex-annotation\{[^}]*\}\s*/g,'').replace(/\[([^\]]+)\]\((?:<[^>]+>|[^)]+)\)/g,'$1')
    .replace(/<oai-mem-citation>[\s\S]*/g,'').replace(/[*#\x60]/g,'').replace(/\s+/g,' ').trim();
  if(!line||/^(?:<|::|Automation:|AGENTS\.md|\[跨对话队列|:codex-annotation)/i.test(line)||
    /(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{12,}|(?:密钥|验证码|密码|token)\s*[:=：]/i.test(line))return '';
  return line.length>limit?line.slice(0,limit-1)+'…':line;
}
function userText(raw){
  const request=raw.split('## My request:').at(-1).trim();
  const annotations=raw.match(/<response-annotations>\s*(\[[\s\S]*?\])\s*<\/response-annotations>/);
  let remarks=[];
  if(annotations){
    try{remarks=JSON.parse(annotations[1]).map(a=>a.annotation).filter(s=>typeof s==='string'&&s.trim());}catch{}
  }
  return [...remarks,request].filter(Boolean).join(' · ');
}

function consume(log,thread,event){
  const v=event.payload;
  if(event.type!=='event_msg'||!v?.turn_id||!event.timestamp||!Number.isFinite(Date.parse(event.timestamp))||
    (v.thread_id&&v.thread_id!==thread))return false;
  const turn=v.turn_id,item=v.item||{},at=event.timestamp;
  const terminal=['task_complete','turn_aborted','task_aborted'].includes(v.type);
  const current=log[thread]||[];
  let record=current.find(r=>r.turn===turn);
  const fresh=()=>{
    if(!record){
      record={turn,at,phase:'active',notes:[],inputs:[],delegates:[]};
      current.unshift(record);log[thread]=current.slice(0,24);
    }
    return record;
  };
  if(terminal){
    if(!record)return false;
    record.phase=v.type==='task_complete'?'answered':'interrupted';
    record.at=at;
    if(record.phase==='answered'){
      record.reply=clean(v.last_agent_message,165)||record.reply;
      const visible=String(v.last_agent_message||'').split('<oai-mem-citation>')[0].trim();
      record.needsReply=/待你确认|请你(?:选择|确认|提供|批准|决定)|请确认是否|需要你(?:确认|授权|提供|选择)|[？?][*）)]*$/.test(visible);
    }
    return true;
  }
  if(v.type!=='item_completed'||v.thread_id!==thread||!item.id)return false;
  const text=()=>item.content?.filter(c=>c.type==='text'||c.type==='Text').map(c=>c.text).join(' ')||'';
  if(item.type==='UserMessage'){
    const value=clean(userText(text()),130);
    if(!value||value.includes('AGENTS.md instructions'))return false;
    fresh();
    if(!record.inputs.some(i=>i.id===item.id))record.inputs.push({id:item.id,title:value,at});
    if(record.inputs.length===1){record.title=value;record.titleSource={part:'input',id:item.id,at};}
    record.inputs=record.inputs.slice(-10);
  }else if(item.type==='FunctionCallOutput'&&item.namespace==='codex_app'&&item.name==='send_message_to_thread'){
    const packet=String(item.output||'').match(/^<codex_delegation>\s*<source_thread_id>([^<]+)<\/source_thread_id>\s*<input>([\s\S]+)<\/input>/);
    if(!packet)return false;
    const title=clean(packet[2].replace(/^\[跨对话队列 [0-9a-f]+\]\s*/,''));
    if(!title)return false;
    fresh();
    if(!record.inputs.some(i=>i.id===item.id))record.inputs.push({id:item.id,title,at,source:packet[1]});
    if(!record.title){record.title=title;record.titleSource={part:'input',id:item.id,at};}
    record.inputs=record.inputs.slice(-10);
  }else if(item.type==='AgentMessage'&&['commentary','final_answer'].includes(item.phase)){
    const note=clean(text(),180);
    if(!note)return false;
    if(!record){
      if(item.phase!=='commentary')return false;
      fresh().title=note;
      record.titleSource={part:'note',id:item.id,at};
    }
    if(item.phase==='final_answer'){record.reply=note;record.replyAt=at;}
    else if(!record.notes.some(x=>x.id===item.id)){
      record.notes.push({id:item.id,text:note,at});record.notes=record.notes.slice(-10);
    }
  }else if(item.type==='McpToolCall'&&item.tool==='send_message_to_thread'&&record){
    const args=item.arguments;
    if(!args?.threadId||record.delegates.some(x=>x.id===item.id))return false;
    record.delegates.push({id:item.id,target:args.threadId,at,status:item.status==='completed'&&!item.result?.isError?'已提交 · 待核收':'发送待核'});
    record.delegates=record.delegates.slice(-12);
  }else if(item.type==='SubAgentActivity'&&item.agent_thread_id&&record){
    const member=record.delegates.find(x=>x.target===item.agent_thread_id);
    const detail={id:item.id,target:item.agent_thread_id,at,title:clean((item.agent_path||'子任务').split('/').pop().replace(/_/g,' '),62),
      status:item.kind==='completed'?'已返回 · 待汇总':item.kind==='started'?'已启动':'已交互'};
    if(member)Object.assign(member,detail);else record.delegates.push(detail);
    record.delegates=record.delegates.slice(-12);
  }else if(item.type==='Plan'&&record&&Array.isArray(item.steps)){
    record.plan=item.steps.filter(s=>typeof s.step==='string').slice(0,40)
      .map(s=>({text:clean(s.step),status:s.status}));
  }else if(record&&((item.type==='CommandExecution'&&item.exit_code===0)||
    (['FileChange','McpToolCall','DynamicToolCall'].includes(item.type)&&['completed','success'].includes(item.status)))){
    record.actionAt=at;
  }else return false;
  record.at=at;
  return true;
}
function relevant(line){
  if(!line.subarray(0,200).includes('"event_msg"'))return false;
  if(!line.includes('"item_completed"'))return ['"task_complete"','"turn_aborted"','"task_aborted"'].some(s=>line.includes(s));
  return ['"UserMessage"','"AgentMessage"','"SubAgentActivity"','"Plan"','"McpToolCall"','"FunctionCallOutput"','"CommandExecution"','"FileChange"','"DynamicToolCall"'].some(s=>line.includes(s));
}
function activitySources(targets){
  const byId=new Map(targets.map(t=>[t.id,t]));
  for(const [id,title] of Object.entries(peerNames)){
    if(!byId.has(id))byId.set(id,{id,title,readOnly:true});
  }
  return [...byId.values()];
}

function createLog(directory){
  const file=path.join(directory,'sidebar-today.json');
  let state={};
  try{state=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}
  // Pre-upgrade previews can end halfway through a desktop annotation.
  // Clean only the display text; the source message is read independently.
  function preview(value){
    return typeof value==='string'?value.replace(/:codex-annotation\{[^}]*\}\s*/g,'').replace(/:codex-annotation\{[^}]*$/,'…'):value;
  }
  for(const turns of Object.values(state)){
    for(const row of turns){
      row.title=preview(row.title);row.reply=preview(row.reply);
      for(const note of row.notes||[])note.text=preview(note.text);
      for(const input of row.inputs||[])input.title=preview(input.title);
    }
  }
  let dirty=false;
  function prune(){
    const today=day(new Date().toISOString());
    for(const [id,list] of Object.entries(state)){
      const keep=list.filter(r=>day(r.at)===today);
      if(keep.length!==list.length)dirty=true;
      if(keep.length)state[id]=keep;else delete state[id];
    }
  }
  prune();
  return {
    activitySources,
    observe(thread,line){
      if(!relevant(line))return;
      let event;try{event=JSON.parse(line.toString('utf8'));}catch{return;}
      if(!event?.timestamp||!Number.isFinite(Date.parse(event.timestamp))||day(event.timestamp)!==day(new Date().toISOString()))return;
      if(consume(state,thread,event))dirty=true;
    },
    commit(){
      prune();
      if(!dirty)return;
      const tmp=file+'.'+process.pid+'.tmp';
      try{fs.mkdirSync(directory,{recursive:true});fs.writeFileSync(tmp,JSON.stringify(state));fs.renameSync(tmp,file);dirty=false;}
      finally{fs.rmSync(tmp,{force:true});}
    },
    turns(thread){return state[thread]||[];},
    overview(targets){
      return activitySources(targets).flatMap(t=>(state[t.id]||[]).filter(record=>record.title).map(record=>({
        thread:t.id,name:peerNames[t.id]||t.title,board:t.board,turn:record.turn,at:record.at,phase:record.phase,title:record.title,
        note:record.phase==='answered'?record.reply:record.notes.at(-1)?.text,
        titleSource:record.titleSource||record.inputs[0]&&{part:'input',id:record.inputs[0].id},
        noteSource:record.phase==='answered'?{part:'reply'}:{part:'note',id:record.notes.at(-1)?.id},
        inputCount:record.inputs.length
      }))).sort((a,b)=>Number(b.phase==='active')-Number(a.phase==='active')||b.at.localeCompare(a.at));
    }
  };
}
module.exports={createLog,consume,day,clean,relevant,peerNames,activitySources,userText};
