// Optional in-window mode. Accept a single explicitly authorized local endpoint.
export async function appWindow(port) {
  if (!Number.isInteger(port) || port<1 || port>65535) throw Error('需要用户指定的本机 Codex 端口。');
  const response=await fetch('http://127.0.0.1:'+port+'/json/list',{redirect:'error',signal:AbortSignal.timeout(2000)});
  if(!response.ok)throw Error('本机连接暂不可读。');
  const rows=await response.json();
  if(!Array.isArray(rows))throw Error('窗口列表格式无效。');
  const matches=rows.filter(row=>{
    if(row?.type!=='page')return false;
    try{
      const u=new URL(row.url);
      return u.protocol==='app:'&&u.host==='-'&&!u.username&&!u.password&&u.pathname==='/index.html'&&!u.hash&&
        [...u.searchParams.keys()].every(k=>k==='restoreLastRoute');
    }catch{return false;}
  });
  if(matches.length!==1)throw Error('需要唯一的本机 Codex 主窗口。');
  const target=matches[0],socket=new URL(target.webSocketDebuggerUrl);
  if(socket.protocol!=='ws:'||!['127.0.0.1','[::1]'].includes(socket.hostname)||Number(socket.port)!==port||
    socket.search||socket.hash||socket.username||socket.password||socket.pathname!=='/devtools/page/'+target.id)
    throw Error('主窗口身份不匹配。');
  return {port,target};
}
export function connectWindow(address){
  const socket=new WebSocket(address);
  const waiting=new Map(),events=new Map();
  let sequence=0;
  const opened=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{reject(Error('连接超时'));socket.close();},3000);
    socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
    socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('本机连接失败'));},{once:true});
  });
  socket.addEventListener('message',e=>{
    let packet;try{packet=JSON.parse(e.data);}catch{return;}
    if(packet.method){events.get(packet.method)?.(packet.params);return;}
    const entry=waiting.get(packet.id);
    if(!entry)return;
    waiting.delete(packet.id);clearTimeout(entry.timer);
    if(packet.error)entry.reject(Error(String(packet.error.message||'宿主拒绝请求')));
    else entry.resolve(packet.result);
  });
  socket.addEventListener('close',()=>{
    for(const item of waiting.values()){clearTimeout(item.timer);item.reject(Error('窗口连接已断开'));}
    waiting.clear();
  });
  return {opened,on:(event,cb)=>events.set(event,cb),close:()=>socket.close(),
    send(method,params={},timeout=3000){
      return new Promise((resolve,reject)=>{
        if(socket.readyState!==WebSocket.OPEN){reject(Error('窗口未就绪'));return;}
        const id=++sequence,timer=setTimeout(()=>{waiting.delete(id);reject(Error('窗口回执超时'));},timeout);
        waiting.set(id,{resolve,reject,timer});
        try{socket.send(JSON.stringify({method,params,id}));}catch(e){clearTimeout(timer);waiting.delete(id);reject(e);}
      });
    }};
}