function projectNotesRules(){
  function completed(i){return i.status==='已完成'||i.status==='已取消';}
  function group(i){
    if(i.kind==='draft')return 'ideas';
    return i.labels?.some(x=>x==='远期'||x==='待排期')?'far':'near';
  }
  function actions(i){
    if(i.kind==='draft')return [{label:'转为近期待办',action:'promote'}];
    if(completed(i))return [{label:'恢复为待办',action:'reopen'}];
    const category=['远期','待排期'].find(x=>i.labels?.includes(x))||'近期';
    const important=i.labels?.includes('重要')===true;
    return [{label:'标记为已完成',action:'complete'},
      ...['近期','远期','待排期'].filter(h=>h!==category).map(h=>({label:'移到'+h,action:'move',body:{horizon:h}})),
      {label:important?'取消重要标记':'标记为重要',action:'important',body:{important:!important}}];
  }
  const memory=globalThis.__projectNotesInputDrafts??=new Map();
  const draftKey=(thread,tab)=>thread&&['near','far','ideas'].includes(tab)?'project-notes/input/'+encodeURIComponent(thread)+'/'+tab:null;
  function remember(key,value){
    if(!key)return;
    if(value)memory.set(key,value);else memory.delete(key);
    try{if(value)sessionStorage.setItem(key,value);else sessionStorage.removeItem(key);}catch{}
  }
  function recall(key){
    if(!key)return '';
    if(memory.has(key))return memory.get(key);
    try{return sessionStorage.getItem(key)||'';}catch{return '';}
  }
  return {completed,group,actions,draftKey,remember,recall};
}
if(typeof module==='object'&&module.exports)module.exports=projectNotesRules;
