'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {userText,clean,activitySources}=require('./worklog.cjs');

function publicText(value){
  const text=String(value||'').replace(/<oai-mem-citation>[\s\S]*$/i,'')
    .replace(/:codex-annotation\{[^}]*\}/g,'').trim();
  return clean(text,1)?text:'';
}

function extract(event,request){
  const p=event?.payload;
  if(event.type!=='event_msg'||p?.turn_id!==request.turn||p.thread_id&&p.thread_id!==request.thread)return '';
  if(request.part==='reply'&&p.type==='task_complete')return publicText(p.last_agent_message);
  if(p.type!=='item_completed'||p.thread_id!==request.thread)return '';
  const item=p.item;
  if(!item||request.id&&request.id!==item.id)return '';
  const text=()=>item.content?.filter(c=>c.type==='Text'||c.type==='text').map(c=>c.text).join('\n')||'';
  if(item.type==='AgentMessage'){
    if(request.part==='reply'&&item.phase==='final_answer'||request.part==='note'&&item.phase==='commentary')
      return publicText(text());
  }
  if(request.part==='input'&&item.type==='UserMessage')return publicText(userText(text()));
  if(request.part==='input'&&item.type==='FunctionCallOutput'&&item.namespace==='codex_app'&&item.name==='send_message_to_thread'){
    const match=String(item.output||'').match(/^<codex_delegation>\s*<source_thread_id>[^<]+<\/source_thread_id>\s*<input>([\s\S]+)<\/input>/);
    if(match)return publicText(match[1].replace(/^\[跨对话队列 [0-9a-f]+\]\s*/,''));
  }
  return '';
}

// Seek close to a known timestamp, then match the actual public event ID.
// The fallback covers old summaries and out-of-order records.
async function seek(file,size,at){
  const wanted=Date.parse(at);
  if(!Number.isFinite(wanted))return size;
  const sample=Buffer.alloc(65536);
  let low=0,high=size;
  while(high-low>1024*1024){
    const mid=Math.floor((high+low)/2);
    const {bytesRead}=await file.read(sample,0,sample.length,mid);
    const offset=sample.subarray(0,bytesRead).indexOf('\n{"timestamp":"');
    if(offset<0)break;
    const stamp=/^\{"timestamp":"([^"]+)"/.exec(sample.toString('utf8',offset+1,Math.min(bytesRead,offset+90)));
    const time=Date.parse(stamp?.[1]);
    if(!Number.isFinite(time))break;
    if(time<wanted-2000)low=mid+offset+1;
    else high=mid;
  }
  return Math.min(size,high+1024*1024);
}

async function fromFile(filename,request,at){
  const file=await fs.open(filename,'r');
  const deadline=Date.now()+14000;
  try{
    const {size}=await file.stat();
    const cursor=await seek(file,size,at);
    const chunk=Buffer.alloc(512*1024);
    async function scan(start,end){
      let tail=Buffer.alloc(0);
      while(end>start){
        if(Date.now()>deadline)throw Error('timeout');
        const pos=Math.max(start,end-chunk.length);
        const {bytesRead}=await file.read(chunk,0,end-pos,pos);
        if(bytesRead!==end-pos)throw Error('file changed');
        const joined=Buffer.concat([chunk.subarray(0,bytesRead),tail]);
        let next=joined.length;
        while(next>0){
          const begin=joined.lastIndexOf(10,next-1)+1;
          if(begin===0&&pos>0)break;
          const line=joined.subarray(begin,next);
          if(line.subarray(0,220).includes('"event_msg"')&&line.includes(request.turn)&&
              (request.id?line.includes(request.id):line.includes('"task_complete"')||line.includes('"final_answer"'))){
            let event;
            try{event=JSON.parse(line.toString('utf8'));}catch{}
            if(event){const text=extract(event,request);if(text)return text;}
          }
          next=begin-1;
        }
        tail=next>0&&next<=4*1024*1024?Buffer.from(joined.subarray(0,next)):Buffer.alloc(0);
        end=pos;
      }
      return '';
    }
    const start=Math.max(0,cursor-3*1024*1024);
    const found=await scan(start,cursor);
    if(found)return found;
    if(cursor===size&&start===0)return '';
    return await scan(0,size);
  }finally{await file.close();}
}

async function readSource(body,log,targets,home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
  if(!body||Object.keys(body).some(k=>!['thread','turn','part','id'].includes(k))||
      !activitySources(targets).some(t=>t.id===body.thread))throw Error('源聊天不可用');
  const record=log.turns(body.thread).find(t=>t.turn===body.turn);
  if(!record)throw Error('已离开当日记录范围');
  let at;
  if(body.part==='reply'&&!body.id&&record.reply)at=record.replyAt||record.at;
  else if(['input','note'].includes(body.part)&&body.id){
    const list=body.part==='input'?record.inputs:record.notes;
    const ref=list.find(item=>item.id===body.id)||
      (record.titleSource?.part===body.part&&record.titleSource.id===body.id?record.titleSource:null);
    at=ref?.at;
  }
  if(!at)throw Error('原消息不匹配');
  const db=new DatabaseSync(path.join(home,'state_5.sqlite'),{readOnly:true,timeout:500});
  let filename;
  try{filename=db.prepare('SELECT rollout_path FROM threads WHERE id=? AND archived=0').get(body.thread)?.rollout_path;}
  finally{db.close();}
  if(!filename)throw Error('来源已归档或暂不可读');
  const text=await fromFile(filename,body,at);
  if(!text)throw Error('原消息暂不可读');
  return {...body,text,at};
}
module.exports={readSource,extract};
