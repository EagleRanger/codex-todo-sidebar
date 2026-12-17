// Self-contained renderer only. Building this string never attaches to Codex.
import {createHash} from 'node:crypto';
import projectNotesRules from '../light/ui-rules.js';
// One self-contained identity check for the renderer and its host-side request guard.
// Codex can leave the previous selection in a collapsed project or a cached page.
export function readSelectedId(){
  const hidden='[hidden],[inert],[aria-hidden="true"],[data-app-shell-active-page="false"]';
  function shown(node){
    if(!node||node.closest(hidden))return false;
    if(node.checkVisibility)return node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
    for(let n=node;n;n=n.parentElement){
      const style=getComputedStyle(n);
      if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return false;
    }
    return true;
  }
  function localId(row){
    const host=row.getAttribute('data-app-action-sidebar-thread-host-id');
    if(host&&host!=='local')return null;
    const id=row.getAttribute('data-app-action-sidebar-thread-id')?.replace(/^local:/,'');
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(id||'')?id:null;
  }
  const rows=[...document.querySelectorAll('[data-app-action-sidebar-thread-id][data-app-action-sidebar-thread-selected="true"]')];
  const visible=rows.filter(shown);
  const editors=[...document.querySelectorAll('main [data-codex-composer-root][data-composer-placement="thread"] [data-above-composer-conversation-id]')]
    .filter(marker=>shown(marker.closest('[data-codex-composer-root]')));
  if(editors.length>1||visible.length>1)return null;
  const active=editors[0]?.getAttribute('data-above-composer-conversation-id')?.replace(/^local:/,'');
  if(visible.length===1){
    const row=visible[0],id=localId(row);
    if(active&&active!==id){
      // A new local tab can keep a provisional sidebar key until its first save.
      const provisional=row.getAttribute('data-app-action-sidebar-thread-id')?.startsWith('local:client-new-thread:');
      if(provisional&&row.getAttribute('data-app-action-sidebar-thread-host-id')==='local'&&
          editors[0].closest('[data-app-shell-active-page="true"]')&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(active))return active;
      return null;
    }
    return id;
  }
  // If the sidebar is folded, require the active composer to corroborate a local row.
  return active&&rows.some(row=>localId(row)===active)?active:null;
}

export function buildRendererSource({bindingName,allowedThreadIds,threadProjects,projectNames,targets=[],leaseMs=0,queueEnabled=false,solo=null,preferNear=false}={}){
  if(typeof bindingName!=='string'||!/^[$A-Z_a-z][$\w]{0,99}$/.test(bindingName))throw new Error('Invalid bindingName');
  if(!Array.isArray(allowedThreadIds))throw new Error('A nonempty thread allowlist is required');
  const ids=[...new Set(allowedThreadIds.map(id=>{
    if(typeof id!=='string')throw new Error('Invalid thread ID');
    const normalized=id.replace(/^local:/,'');
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(normalized))throw new Error('Invalid thread ID');
    return normalized;
  }))].sort();
  const projectId=value=>{if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value))throw new Error('Invalid project ID');return value;};
  const routes=Object.create(null),names=Object.create(null);
  if(threadProjects===undefined){for(const id of ids)routes[id]='framework';}
  else{
    if(!threadProjects||typeof threadProjects!=='object'||Array.isArray(threadProjects))throw new Error('Invalid threadProjects');
    for(const [raw,value]of Object.entries(threadProjects).sort(([a],[b])=>a.localeCompare(b))){
      const id=raw.replace(/^local:/,'');if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(id))throw new Error('Invalid thread ID');
      if(Object.hasOwn(routes,id)&&routes[id]!==value)throw new Error('Conflicting thread projects');routes[id]=projectId(value);
    }
  }
  if(projectNames===undefined&&threadProjects===undefined)names.framework='项目';
  else if(projectNames!==undefined){
    if(!projectNames||typeof projectNames!=='object'||Array.isArray(projectNames))throw new Error('Invalid projectNames');
    for(const [id,name]of Object.entries(projectNames).sort(([a],[b])=>a.localeCompare(b))){projectId(id);if(typeof name!=='string'||!name.trim()||name.length>200||name.includes('\0'))throw new Error('Invalid project name');names[id]=name.trim();}
  }
  const implementationId=createHash('sha256').update(installProjectNotesColumn.toString()).update(readSelectedId.toString()).update(projectNotesRules.toString()).digest('hex');
  return `(${installProjectNotesColumn.toString()})(${JSON.stringify({bindingName,allowedThreadIds:ids,threadProjects:routes,projectNames:names,targets,leaseMs,implementationId,queueEnabled,solo,preferNear})},${projectNotesRules.toString()},${readSelectedId.toString()})`;
}

function installProjectNotesColumn(options,makeRules,selectedChat){
  'use strict';
  if(window.top!==window||(options.solo?location.origin!==options.solo.origin:location.protocol!=='app:'))return {status:'unsupported-surface',mounted:false};
  if(options.solo)selectedChat=()=>options.solo.thread;
  const key='__PROJECT_NOTES_COLUMN_V1__';
  const fingerprint=JSON.stringify(options);
  const previous=globalThis[key];
  if(previous?.fingerprint===fingerprint&&!previous.inspect().disposed)return previous.inspect();
  if(previous&&!previous.inspect?.().disposed)throw Error('已有独立待办栏在运行。');
  const allowed=new Set(options.allowedThreadIds);
  const token='pn-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);
  const frameAttribute='data-project-notes-frame-v1';
  let disposed=false,host=null,shadow=null,shell=null,workspace=null,nativeAside=null,frame=null,style=null;
  let chatId=null,threadId=null,projectId=null,epoch=0,data=null,tab=options.queueEnabled?'execution':'near',editing=null,busy=false,detailSequence=0;
  let status='waiting-layout',width=0,collapsed=false,userCollapsed=false,scheduled=null;
  let loadedEpoch=-1,requestSequence=0,requestCount=0,observer=null,resizeObserver=null;
  let queueVersion=null,queueViewKey=null,queueRequestKey=null,queueCount=0,queueSequence=0;
  let queueScope=null,queueShownScope='chat',queueOptions=[],queueRenderKey=null;
  let observedWorkspace=null,observedAside=null;
  const pending=new Map(),frameMarks=new Map();
  const oldReceive=globalThis.__projectNotesReceiveV1;
  let jumping=false,archivePrompt=null;
  let ui,openMenu=null,overview=null,overviewLoading=false,overviewError='',overviewDetail=null,overviewKey=null,overviewSequence=0,quotaOnly=false,waitingOnly=false,overviewLimit=50;
  let showIdeas=false,orphansOnly=false,waitFilter='',restoringScroll=false;
  const positions=new Map();
  function savedView(id){
    if(!id)return {};
    try{return JSON.parse(sessionStorage.getItem('project-notes/view/'+id)||'{}')||{};}catch{return {};}
  }
  function saveView(){
    if(!chatId||!ui||!options.preferNear||!projectId)return;
    const previous=savedView(chatId);
    const scroll=previous.scroll||{};
    const area=tab==='execution'?ui.executionPane:ui.list;
    if(!restoringScroll&&!directionOpen)scroll[tab]=area.scrollTop;
    const entry={tab,scroll,search:ui.search.value,order:ui.order.value,showIdeas,orphansOnly,waitingOnly,quotaOnly,waitFilter,overviewLimit,
      queueScope,shared:ui.list.querySelector('.shared')?.open??previous.shared};
    positions.set(chatId,entry);
    try{sessionStorage.setItem('project-notes/view/'+chatId,JSON.stringify(entry));}catch{}
  }
  function restoreView(id,project){
    directionOpen=false;newDirection=null;liveActivity=null;addingWork=false;workFilter='all';ui.workSearch.value='';
    if(!options.preferNear){
      if(options.queueEnabled&&!project&&!isGlobalTab())tab='execution';
      return;
    }
    const saved=positions.get(id)||savedView(id);
    const initial=project&&!projectQueueKeys.includes(project)?'near':'execution';
    tab=Object.hasOwn(ui.tabs,saved.tab)&&(project||['overview','execution','work'].includes(saved.tab))?saved.tab:initial;
    ui.search.value=typeof saved.search==='string'?saved.search:'';
    ui.order.value=saved.order==='recent'?'recent':'important';
    showIdeas=!!saved.showIdeas;orphansOnly=!!saved.orphansOnly;
    quotaOnly=!!saved.quotaOnly;waitingOnly=!!saved.waitingOnly;
    waitFilter=waitKinds.includes(saved.waitFilter)?saved.waitFilter:'';
    overviewLimit=Number.isInteger(saved.overviewLimit)?saved.overviewLimit:50;
    queueScope=['chat',...projectQueueKeys].includes(saved.queueScope)?saved.queueScope:null;
    restoringScroll=true;
    ui.list.replaceChildren();ui.done.open=false;
  }
  function restorePosition(){
    if(!restoringScroll||!chatId)return;
    const view=positions.get(chatId)||savedView(chatId);
    const area=tab==='execution'?ui.executionPane:ui.list;
    area.scrollTop=view.scroll?.[tab]||0;
    restoringScroll=false;
  }
  const waitKinds=['等待用户','等待其他对话','待外部条件','执行异常','暂缓'];
  const waitKind=item=>item.wait_for||item.waitFor||waitKinds.find(v=>item.labels?.includes(v))||'';
  const css=`
    :host{all:initial;display:block;height:100%;min-height:0;overflow:hidden;color-scheme:light dark;
      --bg:var(--color-surface,var(--color-token-main-surface,#f8f8f8));--ink:var(--color-token-text-primary,#242424);
      --muted:var(--color-token-text-secondary,#858585);--line:var(--color-token-border-default,#e5e5e5);
      --soft:var(--color-token-list-hover-background,#efefef);--accent:#536b63;--title-size:13px;
      font:13px 'Segoe UI','Microsoft YaHei UI',sans-serif;color:var(--ink);background:var(--bg)}
    *{box-sizing:border-box}button,input,textarea,select{font:inherit;color:inherit}button{border:0;background:none;cursor:pointer}
    button:hover{background:var(--soft)}button:disabled{opacity:.45;cursor:default}
    button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    [hidden]{display:none!important}.shell{position:relative;height:100%;display:flex;flex-direction:column;min-height:0;overflow:hidden;border-left:1px solid var(--line)}
    header{display:flex;align-items:center;gap:5px;padding:14px 10px 8px;flex:none}header strong{font-size:var(--title-size);font-weight:600;flex:1;min-width:0}
    .icon{border-radius:5px;min-width:24px;height:25px;color:var(--muted)}
    .executionPane{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 10px 10px}
    .executionGroup{padding:8px 0;border-bottom:1px solid var(--line)}.executionGroup:last-child{border-bottom:0}
    .executionGroup h3{display:flex;align-items:baseline;gap:6px;margin:0 0 4px;font-size:var(--title-size);font-weight:500}
    .executionGroup h3 span,.executionGroup .empty{color:var(--muted);font-size:11px;font-weight:400}
    .executionGroup .empty{margin:4px 0}
    .executionRow .itemText{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .queueScopes{display:flex;flex-wrap:wrap;gap:3px;margin:0 0 7px}
    .queueScopes button{padding:5px 7px;border-radius:5px;color:var(--muted);font-size:var(--title-size);white-space:nowrap}
    .queueScopes button[aria-pressed=true]{background:var(--soft);color:var(--ink)}
    .queueScopeOverview{display:grid;grid-template-columns:minmax(0,1fr);gap:4px}
    .queueScopeOverview button[data-scope=chat]{justify-self:start}
    .queueScopeOverview button:not([data-scope=chat]){display:flex;align-items:baseline;justify-content:space-between;gap:5px;text-align:left;border:1px solid var(--line);color:var(--ink);white-space:normal}
    .queueScopePreview{color:var(--muted);font-size:10px;line-height:1.5}
    .queueTotals{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin:0;padding:4px 0 8px;border-bottom:1px solid var(--line)}
    .queueTotals div{padding:4px 4px 4px 6px;min-width:0}.queueTotals dt{margin:0;font-size:11px;color:var(--muted)}
    .queueTotals dd{margin:2px 0 0;font-size:16px;font-variant-numeric:tabular-nums}
    .projectQueueSection>h2{margin:9px 0 4px;font-size:var(--title-size);font-weight:600}
    .projectQueueSection h3.projectTaskHeading{margin:6px 0 2px;color:var(--muted);font-size:11px;font-weight:400}
    .queueFold{padding:6px 0}.queueFold>summary{cursor:pointer;font-size:var(--title-size);font-weight:400}
    .queueFold>summary span{margin-left:6px;color:var(--muted);font-weight:400;font-size:11px}
    nav{display:flex;flex-wrap:wrap;gap:1px;padding:0 7px 8px;flex:none}nav button{padding:6px 6px;border-radius:5px;font-size:var(--title-size);font-weight:400;white-space:nowrap;color:var(--muted)}
    .compact{--title-size:12px}.compact nav{padding-inline:5px}.compact nav button{padding-inline:3px}
    nav button[aria-pressed=true]{background:var(--soft);color:var(--ink)}.error,.overviewError{flex:none;margin:0 11px 8px;font-size:11px;line-height:1.6;color:#aa3737;overflow-wrap:anywhere}
    nav .overviewTab{margin-left:auto} .overviewFilters{display:grid;gap:6px;padding:0 10px 7px;flex:none}
    .shell.hasWork header strong{margin-right:62px;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
    .shell.hasWork nav .overviewTab{position:absolute;right:66px;top:12px;font-size:11px;line-height:16px}
    .shell.hasWork nav{justify-content:space-between;padding-inline:6px}
    .shell.hasWork nav button{font-size:12px;padding-inline:5px}
    .shell.hasWork.compact nav button{padding-inline:3px;font-size:11px}
    .workSync{margin:3px 6px;color:var(--muted);font-size:10px}.workTools{display:grid;gap:6px}.workSearchLine{display:flex;gap:6px}
    .workSearchLine input{flex:1}.workSearchLine button{color:var(--accent)}
    .workTools .filterRow button{flex:1;padding-inline:2px;white-space:nowrap;border:0}
    .workTools .filterRow button[aria-pressed=true]{font-weight:600}
    .workGroup,.workSingle{border-bottom:1px solid var(--line);padding:5px 0}
    .workGroup>summary,.workSingle{display:grid;grid-template-columns:22px minmax(0,1fr) auto;gap:3px;align-items:baseline;overflow-wrap:anywhere}
    .workGroup>summary{padding:7px 3px;font-size:13px;cursor:pointer;list-style:none}
    .workGroup[data-work-review]>summary{display:block}
    .workGroup>summary:hover{background:var(--soft);border-radius:5px}
    .workGroup>summary::-webkit-details-marker{display:none}
    .workTotal,.workIndex{font-size:11px;font-variant-numeric:tabular-nums;color:var(--muted)}
    .workIndex{color:var(--accent);font-weight:600;text-align:center}
    .workTotal:after{content:' ›';margin-left:4px}.workGroup[open] .workTotal:after{content:' ⌄'}
    .workGroup>.entry{margin-left:12px;border-left:1px solid var(--line);padding-left:5px}
    .workGroup>.entry .title{padding:5px 7px}
    .workSingle>.entry{grid-column:2/-1;min-width:0}.workSingle .title{padding-inline:2px}
    .workSingle .itemText{font-weight:600}
    .overviewFilters.isWork>:not(.workTools,.overviewError){display:none}
    .overviewFilters:not(.isWork)>.workTools{display:none}
    .workForm .workCheck{display:flex;align-items:center;gap:5px;font-size:12px}
    .workForm .workCheck input{width:auto}
    .planLink{display:flex;align-items:center;gap:6px;width:100%;min-width:0;text-align:left;font-size:11px;padding:2px 0;color:var(--accent)}
    .planLink span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;color:var(--ink)}
    .planLink small{white-space:nowrap;font-size:11px}
    .overviewFilters input,.overviewFilters select,.overviewFilters button{min-width:0;border:1px solid var(--line);border-radius:5px;padding:5px 6px;background:var(--bg);font-size:11px}
    .filterRow{display:flex;gap:5px}.overviewFilters select{flex:1}.overviewFilters button[aria-pressed=true]{background:var(--soft);color:var(--ink)}
    .overviewSummary{margin:0;color:var(--muted);font-size:10px;overflow-wrap:anywhere}.more{width:100%;padding:7px;color:var(--accent);font-size:11px}
    .list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 10px;scrollbar-width:thin}
    .entry{padding:2px 0}.row{border-radius:7px}
    .title{width:100%;display:grid;gap:3px;padding:8px 7px;border-radius:7px;min-width:0;text-align:left;line-height:1.5;font-size:var(--title-size);overflow-wrap:anywhere}
    .title[aria-expanded=true],.entry:has(.detail) .title{background:var(--soft)}
    .rowMeta{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0;font-size:10px;color:var(--muted)}
    .rowMeta time{flex:none;font-variant-numeric:tabular-nums}.rowStatus{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .statusMark{margin-right:3px}.rowStatus.isDone{color:var(--accent)}.rowStatus.inProgress{color:#4f73a6}
    @media(prefers-color-scheme:dark){.rowStatus.inProgress{color:#9fbbe5}}
    .itemMenu{position:absolute;z-index:2;width:158px;max-width:calc(100% - 12px);max-height:calc(100% - 12px);overflow:auto;padding:4px;background:var(--bg);border:1px solid var(--line);border-radius:8px;box-shadow:0 5px 18px #0003}
    .itemMenu [role=menuitem]{display:block;width:100%;min-height:28px;padding:5px 9px;border-radius:4px;text-align:left;font-size:12px;overflow-wrap:anywhere;color:inherit;text-decoration:none;cursor:pointer}.itemMenu [role=menuitem]:hover{background:var(--soft)}.itemMenu [aria-disabled=true]{opacity:.45;cursor:default}.itemMenu [role=menuitem]:focus-visible{outline-offset:-2px}
    .archivePrompt{margin:3px 7px 7px;padding:9px;border:1px solid var(--line);border-radius:7px;background:var(--soft);font-size:11px;line-height:1.6}
    .archivePrompt p{margin:0 0 8px;overflow-wrap:anywhere}
    .archivePrompt button{border-color:var(--muted)}.archivePrompt .confirmArchived{color:var(--accent);font-weight:600}
    .menuDivider{height:1px;margin:4px 5px;background:var(--line)}
    .meta{color:var(--muted);font-size:10px;margin:5px 0 0 24px}.empty{margin:14px 1px;color:var(--muted);font-size:11px;line-height:1.8}
    .detail{margin:4px 7px 8px;padding:9px 0 0;border-top:1px solid var(--line);display:grid;gap:8px}.detail label{font-size:10px;color:var(--muted);display:grid;gap:5px}
    .detail input,.detail textarea{width:100%;min-width:0;border:1px solid var(--line);border-radius:5px;background:var(--bg);padding:7px;font-size:11px;line-height:1.6}
    textarea{resize:vertical}.sources,.notes{font-size:10px;line-height:1.6;color:var(--muted);white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;margin:0}
    .waitHeading{margin:8px 7px 3px;color:var(--muted);font-size:12px}
    .workPlan{flex:none;max-height:44%;overflow:auto;overscroll-behavior:contain;margin:0 10px 7px;padding:4px 6px 7px;border-bottom:1px solid var(--line);font-size:12px;line-height:1.55}
    .workPlan:empty{display:none}.workPlan summary,.todayLog summary{cursor:pointer;overflow-wrap:anywhere;color:var(--muted);padding:4px 0}
    .stepLine{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:7px;margin:5px 0;align-items:baseline;overflow-wrap:anywhere}
    .stepLine>span:first-child{color:var(--muted);font-size:11px;max-width:6em}
    .stepLine.current>span:first-child{color:var(--accent);font-weight:600}
    .stepLine.current{font-size:var(--title-size)}.stepLine.change>span:first-child{color:#ac681d}
    .workPlan .notes,.todayLog .notes{font-size:11px;line-height:1.6;margin:3px 0 7px}
    .stepLine .truncate{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
    .stepButton{display:grid;width:100%;min-width:0;grid-template-columns:max-content minmax(0,1fr) 12px;gap:7px;align-items:baseline;text-align:left;padding:6px 5px;border-radius:7px;margin:1px 0;line-height:1.6}
    .stepButton .readArrow,.todayButton .readArrow{color:var(--muted);font-size:15px;line-height:1;font-weight:400}
    .stepButton:hover .readArrow,.stepButton:focus-visible .readArrow{color:var(--ink)}
    .stepButton .stepCopy{white-space:normal;overflow-wrap:anywhere;min-width:0}
    .stepButton .stepLabel{color:var(--muted);font-size:11px;max-width:6em}
    .compact .stepButton{gap:4px;padding-inline:2px}.compact .stepButton .stepLabel{max-width:4em}
    .stepButton.current .stepLabel{color:var(--accent);font-weight:600}
    .stepButton.change .stepLabel{color:#ac681d}
    .todayButton{display:grid;grid-template-columns:minmax(0,1fr) 12px;align-items:center;gap:3px 6px;padding:7px 5px;width:100%;text-align:left;border-radius:7px;line-height:1.5}
    .todayButton .dayTag{grid-column:1/-1;overflow-wrap:anywhere}
    .shell.reading>:not(.readingPane){visibility:hidden;pointer-events:none}
    .readingPane{position:absolute;inset:0;z-index:3;background:var(--bg);color:var(--ink);display:flex;flex-direction:column;min-width:0}
    .readBar{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--line);padding:8px;gap:3px;flex:none}
    .readBar button,.readRetry{font-size:12px;padding:6px 8px;border-radius:5px}
    .readBar .copyText{color:var(--accent)}.readBar button:disabled{color:var(--muted)}
    .direction{margin:1px 10px 6px;padding:5px 6px 7px;display:grid;gap:3px;text-align:left;border-bottom:1px solid var(--line);border-radius:5px 5px 0 0;min-width:0;flex:none}
    .directionMeta,.directionHeading,.stageProgress{display:flex;align-items:center;justify-content:space-between;gap:6px;color:var(--muted);font-size:11px;line-height:1.6}
    .directionMeta>span:first-child,.directionHeading button,.addChild{color:var(--accent);font-weight:500}
    .direction strong,.directionHint{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.5}
    .directionHint{font-size:11px;color:var(--muted)}
    .directionHeading{margin:5px 5px 2px}.directionHeading strong{font-size:12px;color:var(--ink);font-weight:600}
    .directionHeading button,.addChild{border-radius:5px;padding:5px;font-size:11px}
    .directionGoal .itemText{font-size:15px;font-weight:600}
    .directionText,.directionReceipt,.directionNow,.directionAcceptance{margin:4px 7px 9px;font-size:12px;line-height:1.6;overflow-wrap:anywhere;white-space:pre-wrap;user-select:text}
    .directionReceipt,.directionText{font-size:11px;color:var(--muted)}
    .directionReceipt,.directionStage,.directionFold{border-bottom:1px solid var(--line);padding-bottom:8px}
    .directionNow{border-left:2px solid var(--accent);padding-left:8px;margin-top:5px}
    .directionFold summary{padding:7px;cursor:pointer;font-size:12px}
    .directionStage{border-left:1px solid var(--line);margin:9px 4px 12px 6px;padding:2px 0 5px 7px}
    .stageProgress{margin:0 7px;flex-wrap:wrap;font-variant-numeric:tabular-nums}
    .stageProgress progress{height:6px;min-width:46px;flex:1;width:45%;accent-color:var(--accent)}
    .childCard,.addChild{margin-left:10px}.childCard .title{padding-block:5px}
    .childCard .itemText{font-size:12px}.directionStage>.entry:not(.childCard) .itemText{font-weight:600}
    .detail select{min-width:0;width:100%;max-width:100%;border:1px solid var(--line);background:var(--bg);font-size:12px;border-radius:5px;padding:6px}
    .detail,.detail label,.detailActions{min-width:0;grid-template-columns:minmax(0,1fr)}
    .newDirection{border-top:none;background:var(--soft);margin:4px 0 12px;padding:10px;border-radius:8px}
    .list .directionStage .detailActions{flex-wrap:wrap}
    @media(prefers-color-scheme:dark){:host{--accent:#a8c6bb}}
    .shell{cursor:default;caret-color:transparent}
    .shell input:read-write,.shell textarea:read-write{cursor:text;caret-color:auto}
    .shell select,.shell summary{cursor:pointer}
    .stepCopy,.turnTitle{user-select:text;cursor:pointer}
    .readerContent{min-height:0;overflow:auto;overscroll-behavior:contain;padding:14px 14px 24px;scrollbar-width:thin;font-size:13px;line-height:1.8;overflow-wrap:anywhere;user-select:text;cursor:default}
    .compact .readerContent{padding:10px}
    .readerContent:focus{outline:none}
    .readerContent h2,.readerContent h3{margin:0 0 9px;font-size:14px;line-height:1.55}
    .readerContent h3{margin-top:17px}
    .readerContent p{margin:0 0 10px;white-space:pre-wrap}
    .readerContent .readContext{font-size:11px;color:var(--muted);margin-bottom:13px}
    .readerContent .readNotice{font-size:12px;color:var(--muted)}
    .readerContent pre{background:var(--soft);padding:9px;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55;font-size:12px;user-select:text}
    .readerContent table{width:100%;border-collapse:collapse;font-size:12px;line-height:1.55;margin:9px 0 14px}
    .readerContent td,.readerContent th{padding:6px 4px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;overflow-wrap:anywhere;white-space:normal}
    .readerContent th{background:var(--soft);font-weight:500}
    .readerContent .readLink{color:var(--accent);text-decoration:underline;text-underline-offset:3px;cursor:pointer;border-radius:3px;font-size:inherit;display:inline;white-space:normal;text-align:left;overflow-wrap:anywhere;padding:0}
    .readerContent .readPath{display:block;font-size:11px;line-height:1.6;white-space:pre-wrap;font-family:monospace;overflow-wrap:anywhere;margin:4px 0 9px;color:var(--muted)}
    .readerContent .bullet{padding-left:13px;text-indent:-12px}
    .readerContent .readSection{padding-top:12px;border-top:1px solid var(--line)}
    .readerContent .readRetry{color:var(--accent);border:1px solid var(--line)}
    .readerSwitch{display:flex;margin:8px 12px 0;padding:3px;background:var(--soft);border-radius:7px;gap:2px}
    .readerSwitch button{flex:1;white-space:nowrap;font-size:12px;padding:5px 3px;border-radius:5px;color:var(--muted)}
    .readerSwitch button[aria-pressed=true]{background:var(--bg);color:var(--ink);box-shadow:0 1px 2px #0001}
    .stepButton.longPreview .stepLabel::after{display:block;content:'全文';font-weight:400;font-size:11px;margin-top:3px;color:var(--accent)}
    .readBar .readBack{font-size:13px}
    .readBar button{white-space:nowrap}
    .readingPane [hidden]{display:none!important}
    .planHead{display:flex;justify-content:space-between;gap:6px;align-items:center;color:var(--muted);font-size:11px}
    .todayLog{font-size:12px;margin:1px 5px 7px;overflow-wrap:anywhere}
    .todayButton+.todayButton{border-top:1px solid var(--line)}
    .todayLog .turnTitle{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
    .workPlan:not(:empty):not([hidden])~.list>.empty.onlyNear{display:none}
    .todayLog .dayTag{display:block;color:var(--muted);font-size:11px;margin-top:3px}
    .activity{flex:none;text-align:left;padding:6px 9px;margin:0 10px 5px;border-radius:6px;background:var(--soft);font-size:12px;color:var(--accent)}
    .shared>summary,.executionHistory>summary{padding:9px 6px;cursor:pointer;color:var(--muted);font-size:12px}
    .shared{margin-top:4px;border-top:1px solid var(--line)}
    .moreFilters{display:flex;gap:5px;align-items:center;flex-wrap:wrap}
    .moreFilters select{flex:1;max-width:100%}
    .moreFilters button[aria-pressed=true],.filterRow button[aria-pressed=true]{background:var(--soft);color:var(--ink)}
    .detail select{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);padding:6px;border-radius:5px;max-width:100%}
    .detail .next,.next{font-size:12px;line-height:1.55;color:var(--ink);overflow-wrap:anywhere;margin:1px 7px 7px}
    .rowStatus.isProblem,.problem{color:#af561a}
    @media(prefers-color-scheme:dark){.rowStatus.isProblem,.problem{color:#ffba81}}
    .threadPicker summary{cursor:pointer;padding:5px 0}.threadPicker input{margin:4px 0}
    .threadChoices{max-height:160px;overflow-y:auto;overscroll-behavior:contain;border:1px solid var(--line);border-radius:5px}
    .threadChoices button{display:block;width:100%;text-align:left;padding:6px;overflow-wrap:anywhere}.threadChoices small{display:block;color:var(--muted)}
    .planSteps{display:grid;gap:6px}.planSteps strong{font-size:11px;font-weight:600}
    .planSteps ol{margin:0;padding-inline-start:20px;font-size:11px;line-height:1.55}
    .planSteps li{padding:3px 0;overflow-wrap:anywhere}
    .planSteps li button{width:100%;text-align:left;padding:2px 4px;border-radius:4px}
    .planSteps li[data-done=true]{color:var(--accent)}.planSteps summary{cursor:pointer;font-size:11px}
    .planSteps textarea{margin:5px 0}.planSteps details button{padding:4px 6px;border:1px solid var(--line);border-radius:5px;font-size:11px}
    .detailActions{display:flex;gap:5px;flex-wrap:wrap}.detailActions button{border:1px solid var(--line);border-radius:5px;padding:6px 8px;font-size:11px}
    .add{flex:none;display:flex;align-items:center;gap:4px;padding:10px;border-top:1px solid var(--line);font-size:var(--title-size);font-weight:400}.add input{width:0;flex:1;min-width:0;border:0;background:none;padding:6px 0}.add input::placeholder{font:inherit}.add button{color:var(--accent);white-space:nowrap;padding:5px}
    .addIcon{flex:none;inline-size:1em;block-size:1em;display:grid;place-items:center;line-height:1}
    .completed{flex:none;max-height:25%;overflow:auto;padding:2px 10px}.completed summary{padding:7px 0;cursor:pointer;font-size:var(--title-size);font-weight:400}.completed .entry{padding:2px 0}
    footer{padding:9px 11px 11px;color:var(--muted);font-size:9px;line-height:1.6;flex:none}.rail{height:100%;width:100%;display:flex;flex-direction:column;align-items:center;padding-top:13px;gap:10px;border-left:1px solid var(--line)}
    .rail button{padding:6px 4px;writing-mode:vertical-rl;letter-spacing:3px;font-size:12px}
    @media(prefers-color-scheme:dark){:host{--bg:var(--color-surface,var(--color-token-main-surface,#202020));--ink:var(--color-token-text-primary,#e6e6e6);--muted:var(--color-token-text-secondary,#999);--line:var(--color-token-border-default,#3c3c3c);--soft:var(--color-token-list-hover-background,#353535);--accent:#a0b6aa}.error,.overviewError{color:#ef9b9b}}
  `;
  function element(tag,className,text){const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=String(text);return node;}
  function button(text,className,handler,label){const node=element('button',className,text);node.type='button';if(label)node.setAttribute('aria-label',label);if(handler)node.addEventListener('click',handler);return node;}
  function owned(node){return Boolean(node&&(node===host||node===style||host?.contains(node)));}
  function visible(node,large=false,allowMask=false){
    if(!node?.isConnected||node.closest('[data-app-shell-active-page="false"]'))return false;
    const rect=node.getBoundingClientRect();if(rect.width<=(large?100:0)||rect.height<=(large?100:0))return false;
    for(let current=node;current&&current.nodeType===1;current=current.parentElement){
      const value=getComputedStyle(current);
      if(current.hidden||(!allowMask&&current.getAttribute('aria-hidden')==='true')||value.display==='none'||['hidden','collapse'].includes(value.visibility)||(value.opacity&&Number(value.opacity)===0))return false;
    }
    return true;
  }
  // A native popup can mask the app root for accessibility while its flex row
  // is still on screen. Keep only the existing mount. Never use the mask as
  // evidence of which chat owns a request.
  function coveredByPopup(){
    if(!host?.isConnected||host.parentElement!==workspace||!workspace.contains(frame))return false;
    const mask=frame.closest('[aria-hidden="true"],[inert]');
    if(!mask||!visible(host,false,true)||!visible(frame,false,true))return false;
    if(mask.matches('[data-aria-hidden],[data-inert-ed]'))return true;
    return [...document.querySelectorAll('[role="menu"],[role="dialog"],[role="alertdialog"],[data-radix-popper-content-wrapper]')]
      .some(popup=>!mask.contains(popup)&&visible(popup));
  }
  function threadProject(id){return id&&allowed.has(id)&&Object.hasOwn(options.threadProjects,id)?options.threadProjects[id]:null;}
  function findAppShellLayout(){
    const viewports=[...document.querySelectorAll('main[data-app-shell-main-surface="default"] [data-app-shell-workspace-layout="split"][data-app-shell-right-panel-full-width="false"]')].filter(node=>visible(node,true));
    if(viewports.length!==1)return {error:viewports.length?'ambiguous-layout':'waiting-layout'};
    const viewport=viewports[0],parent=viewport.parentElement;
    const {display,flexDirection}=getComputedStyle(parent);
    if(display!=='flex'||flexDirection!=='row')return {error:'unknown-layout'};
    const frames=[...viewport.children].filter(node=>node.matches('[class~="@container/app-shell-main-content"]')&&visible(node));
    if(frames.length!==1)return {error:'ambiguous-frame'};
    const rightSlots=[...parent.children].filter(node=>node!==host&&node!==viewport);
    // The active-page wrapper uses display:contents. Its visible children share the flex row.
    const blocks=rightSlots.flatMap(node=>node.matches('[data-app-shell-active-page="true"]')&&getComputedStyle(node).display==='contents'
      ?[...node.children].filter(visibleNode=>visible(visibleNode)).map(panel=>({panel,slot:node}))
      :visible(node)?[{panel:node,slot:node}]:[]);
    if(blocks.length>1||blocks.some(({panel})=>panel.tagName!=='ASIDE'&&!panel.querySelector('[role="separator"]')))return {error:'unknown-native-aside'};
    return {parent,viewport,frame:frames[0],right:blocks[0]?.panel||null,rightSlot:blocks[0]?.slot||null};
  }
  function findLayout(){
    if(options.solo){
      const parent=document.getElementById('panel'),frame=document.getElementById('frame');
      return parent&&frame?{parent,frame,viewport:frame,right:null}:{error:'waiting-layout'};
    }
    const workspaces=[...document.querySelectorAll('div[class*="WorkspaceContent-"]')].filter(node=>visible(node,true));
    if(!workspaces.length)return findAppShellLayout();
    if(workspaces.length!==1)return {error:'ambiguous-layout'};
    const parent=workspaces[0],children=[...parent.children].filter(node=>node!==host);
    if(getComputedStyle(parent).display!=='flex')return {error:'unknown-layout'};
    const viewports=children.filter(node=>node.matches('div[class*="MainContentViewport-"]'));
    const asides=children.filter(node=>node.tagName==='ASIDE');
    if(viewports.length!==1||asides.length>1)return {error:'unknown-layout'};
    const viewport=viewports[0],right=asides[0]||null;
    if(right&&(!right.querySelector('[role="separator"]')||!visible(right)))return {error:'unknown-native-aside'};
    if(!visible(viewport))return {error:'waiting-viewport'};
    const frames=[...viewport.querySelectorAll('div[class*="MainContentFrame-"]')].filter(node=>visible(node));
    if(frames.length!==1)return {error:'ambiguous-frame'};
    return {parent,viewport,right,frame:frames[0]};
  }
  function clearRequests(message){
    for(const item of pending.values()){clearTimeout(item.timer);item.reject(new Error(message));}pending.clear();
  }
  function permitted(){const selected=selectedChat();return !disposed&&host?.isConnected&&threadId&&projectId&&selected===threadId&&threadProject(selected)===projectId;}
  function overviewPermitted(){return !disposed&&host?.isConnected&&chatId&&selectedChat()===chatId;}
  const captureReceipts=new Map();
  function request(method,body={}){
    if(coveredByPopup())return Promise.reject(new Error('请先关闭弹窗。'));
    const global=method==='read-source'||method==='overview'||method==='overview-detail'||method==='overview-action'||method==='queue-state'||(method==='jump'&&Object.hasOwn(body,'board'));
    if(!(global?overviewPermitted():permitted()))return Promise.reject(new Error(global?'当前未选中对话，无法读取总待办。':'当前项目尚未接入待办。'));
    if(!global&&!['state','detail','action','jump','queue-card'].includes(method))return Promise.reject(new Error('不支持这个入口。'));
    const binding=globalThis[options.bindingName];if(typeof binding!=='function')return Promise.reject(new Error('本地连接尚未就绪，请刷新。'));
    const id=token+'-'+(++requestSequence),requestEpoch=epoch,requestThread=global?chatId:threadId,requestProject=global?null:projectId;requestCount++;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(new Error(method==='action'||method==='overview-action'?'保存回执超时，请先刷新核对，勿重复提交。':'读取超时，请刷新。'));},20000);
      pending.set(id,{resolve,reject,timer,epoch:requestEpoch,threadId:requestThread,project:requestProject,global});
      if(method==='action'&&body.action==='create'&&!body.roadmap){
        captureReceipts.set(id,{key:inputKey(),raw:ui.newTitle.value,project:requestProject});
        setTimeout(()=>captureReceipts.delete(id),21000);
      }
      try{binding(JSON.stringify({id,method,threadId:requestThread,project:requestProject,body}));}catch{clearTimeout(timer);pending.delete(id);reject(new Error('本地连接中断，请刷新核对，勿重复提交。'));}
    });
  }
  function receive(id,result){
    const saved=captureReceipts.get(id);
    captureReceipts.delete(id);
    if(saved&&result?.ok===true&&result.data?.project?.id===saved.project&&recall(saved.key)===saved.raw){
      remember(saved.key,'');
      if(!disposed&&inputKey()===saved.key&&ui.newTitle.value===saved.raw)ui.newTitle.value='';
    }
    const item=pending.get(id);
    if(!item){if(typeof oldReceive==='function')oldReceive(id,result);return;}
    clearTimeout(item.timer);
    if(coveredByPopup()){
      // No retry and no new request. A real switch clears this entry first.
      item.resume=()=>receive(id,result);
      schedule();return;
    }
    pending.delete(id);
    const current=item.global?overviewPermitted()&&item.threadId===chatId:permitted()&&item.threadId===threadId&&item.project===projectId;
    if(!current||item.epoch!==epoch){item.reject(new Error('对话或项目已切换，旧回执未应用。'));return;}
    if(result?.ok===true)item.resolve(result.data);else item.reject(new Error(typeof result?.error==='string'?result.error:'操作未完成，请刷新核对。'));
  }
  function error(message){if(!disposed&&ui){ui.error.textContent=message||'';ui.error.hidden=!message;}}
  const executionStatuses=['正在做','排队中','已做完'];
  const extraStatuses=['需处理','待接回','待核收','已核历史','阶段回执'];
  const isQueueStatus=value=>executionStatuses.includes(value)||extraStatuses.includes(value);
  let planSignature=null;
  function shortTime(at){
    const stamp=Date.parse(at);
    return Number.isFinite(stamp)?new Date(stamp).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false}):'';
  }
  let reading=null;
  const readPositions=new Map();
  function closeReader(restore=true){
    const view=reading;
    if(!view)return;
    if(view.loaded){
      if(readPositions.size>=60)readPositions.delete(readPositions.keys().next().value);
      readPositions.set(view.positionKey,view.body.scrollTop);
    }
    reading=null;
    view.pane.remove();
    shell.classList.remove('reading');
    if(restore&&view.epoch===epoch&&view.chat===selectedChat()){
      const trigger=view.trigger.isConnected?view.trigger:
        [...shadow.querySelectorAll('[data-reader-key]')].find(n=>n.dataset.readerKey===view.key);
      if(trigger)trigger.focus({preventScroll:true});
    }
  }
  function inlineText(node,text){
    const tokens=/\*\*([^*\n]+)\*\*|\x60([^\x60\n]+)\x60|\[([^\]\n]+)\]\((?:<([^>\n]+)>|([^\n)]+))\)/g;
    let at=0,match;
    while((match=tokens.exec(text))){
      node.append(document.createTextNode(text.slice(at,match.index)));
      if(match[1])node.append(element('strong','',match[1]));
      else if(match[2])node.append(element('code','',match[2]));
      else{
        const path=element('span','readPath',match[4]||match[5]);path.hidden=true;
        const link=button(match[3],'readLink',()=>{
          path.hidden=!path.hidden;link.setAttribute('aria-expanded',String(!path.hidden));
        });
        link.title='显示或收起原始地址';link.setAttribute('aria-expanded','false');
        node.append(link,path);
      }
      at=tokens.lastIndex;
    }
    node.append(document.createTextNode(text.slice(at)));
  }
  function formatReading(parent,text){
    const lines=text.replace(/\r\n?/g,'\n').split('\n');
    const cells=s=>s.trim().replace(/^\||\|$/g,'').split('|').map(v=>v.trim());
    let code=null;
    for(let n=0;n<lines.length;n++){
      const line=lines[n];
      if(/^\s*\x60{3}/.test(line)){
        if(code){parent.append(element('pre','',code.join('\n')));code=null;}
        else code=[];
        continue;
      }
      if(code){code.push(line);continue;}
      if(!line.trim())continue;
      if(/^\s*\|/.test(line)&&/^\s*\|/.test(lines[n+1]||'')&&cells(lines[n+1]).every(s=>/^:?-+:?$/.test(s))){
        const table=element('table');
        const append=(row,tag)=>{
          const tr=element('tr');
          for(const value of cells(row)){const cell=element(tag);inlineText(cell,value);tr.append(cell);}
          table.append(tr);
        };
        append(line,'th');n++;
        while(/^\s*\|/.test(lines[n+1]||''))append(lines[++n],'td');
        parent.append(table);continue;
      }
      const heading=/^#{1,6}\s+(.+)/.exec(line);
      const bullet=/^\s*[-*]\s+(.+)/.exec(line);
      const block=element(heading?'h3':'p',bullet?'bullet':'');
      inlineText(block,heading?heading[1]:bullet?'• '+bullet[1]:line);
      parent.append(block);
    }
    if(code)parent.append(element('pre','',code.join('\n')));
  }
  function showReading(trigger,options){
    if(!trigger.isConnected||!overviewPermitted()||reading)return;
    closeItemMenu();
    const {context,original}=options;
    const pane=element('section','readingPane'),bar=element('div','readBar'),body=element('div','readerContent');
    const view={key:trigger.dataset.readerKey,pane,body,trigger,chat:chatId,epoch,loaded:false,sequence:0};
    reading=view;
    pane.setAttribute('aria-label','阅读详情');pane.setAttribute('role','region');
    const back=button('‹ 返回','readBack',()=>closeReader(),'返回列表');
    const copy=button('复制全文','copyText',async()=>{
      try{await navigator.clipboard.writeText(view.text);copy.textContent='已复制';}
      catch{
        const range=document.createRange();range.selectNodeContents(view.article);
        const selection=shadow.getSelection?.()||document.getSelection();
        selection.removeAllRanges();selection.addRange(range);
        copy.textContent='请按 Ctrl+C';
      }
    });
    copy.setAttribute('aria-live','polite');copy.disabled=true;
    body.tabIndex=0;
    bar.append(back,copy);pane.append(bar);
    let selected=options;
    const choices=element('div','readerSwitch');
    if(original?.ref&&options.ref?.part!=='input'){
      const sections=[original,options];
      choices.setAttribute('role','group');choices.setAttribute('aria-label','阅读内容');
      for(const section of sections){
        const label=section===original?'原要求':options.ref?.part==='reply'?'答复':'进展';
        const choose=button(label,'',()=>{
          if(selected===section)return;
          if(view.loaded)readPositions.set(view.positionKey,body.scrollTop);
          selected=section;
          void load();
        });
        choices.append(choose);
      }
      pane.append(choices);
    }
    pane.append(body);
    pane.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeReader();}
      if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a'&&view.article){
        event.preventDefault();event.stopPropagation();
        const selection=shadow.getSelection?.()||document.getSelection();
        const range=document.createRange();range.selectNodeContents(view.article);
        selection.removeAllRanges();selection.addRange(range);
      }
    });
    shell.classList.add('reading');shell.append(pane);
    body.focus({preventScroll:true});
    const current=()=>reading===view&&view.epoch===epoch&&view.chat===selectedChat()&&pane.isConnected;
    async function load(){
      if(!current())return;
      const {heading,summary,ref,extra}=selected;
      const sequence=++view.sequence;
      view.loaded=false;
      view.positionKey=view.key+(selected===options?'|main':'|request');
      for(const [index,choice] of [...choices.children].entries()){
        choice.setAttribute('aria-pressed',String(index===(selected===original?0:1)));
      }
      body.setAttribute('aria-label',heading+'正文');
      let value=summary,notice='';
      body.replaceChildren(element('h2','',heading));
      body.scrollTop=0;
      if(context)body.append(element('p','readContext',context));
      const status=element('p','readNotice','正在读取原文…');
      status.setAttribute('role','status');body.append(status);copy.disabled=true;
      if(ref){
        try{
          const result=await request('read-source',ref);
          if(!current()||sequence!==view.sequence)return;
          if(!result?.text||result.thread!==ref.thread||result.turn!==ref.turn||
              result.part!==ref.part||result.id!==ref.id)throw Error('来源不一致');
          value=result.text;
        }catch{
          if(!current()||sequence!==view.sequence)return;
          notice='原文暂时无法读取，下面是已保存的摘要。';
        }
      }
      status.remove();
      if(notice)body.append(element('p','readNotice',notice),button('重试','readRetry',()=>void load()));
      const article=element('article');
      formatReading(article,value);
      if(extra){
        const detail=element('div','readSection');formatReading(detail,extra);article.append(detail);
      }
      body.append(article);
      view.article=article;
      view.text=[value,extra].filter(Boolean).join('\n\n');
      copy.textContent=notice?'复制摘要':'复制全文';copy.disabled=false;
      if(!notice){view.loaded=true;body.scrollTop=readPositions.get(view.positionKey)||0;}
    }
    void load();
  }
  function readingButton(options,className){
    const trigger=button(undefined,className,event=>{
      const selection=shadow.getSelection?.()||document.getSelection();
      if(event.detail&&selection&&!selection.isCollapsed&&trigger.contains(selection.anchorNode))return;
      showReading(trigger,options);
    });
    const ref=options.ref;
    trigger.dataset.readerKey=JSON.stringify([chatId,ref?.thread,ref?.turn,ref?.part,ref?.id,options.heading,ref?'':options.summary]);
    trigger.title='点击查看全文';
    trigger.setAttribute('aria-label',options.heading+' · 查看全文 · '+options.summary);
    return trigger;
  }
  function readArrow(){
    const arrow=element('span','readArrow','›');arrow.setAttribute('aria-hidden','true');return arrow;
  }
  function originalRequest(record){
    return record?.inputRef?{heading:'原要求',summary:record.title,ref:record.inputRef}:null;
  }
  function timelineLine(label,text,cls='',compact=false,ref=null,extra='',heading=label,original=null){
    const row=readingButton({heading,summary:text,ref,extra,original,context:heading===label?'':label},'stepLine stepButton '+cls);
    if(compact&&text.length>55)row.classList.add('longPreview');
    row.append(element('span','stepLabel',label),element('span','stepCopy'+(compact?' truncate':''),text),readArrow());
    return row;
  }
  function drawPlan(plan){
    const panel=ui.workPlan;
    const signature=JSON.stringify([chatId,tab,plan]);
    if(signature===planSignature)return;
    const oldFold=panel.querySelector('details');
    const position=panel.scrollTop,keepOpen=oldFold?.open;
    planSignature=signature;
    panel.replaceChildren();
    if(!plan)return;
    if(plan.error){panel.append(element('p','notes',plan.error));return;}
    const steps=plan.steps||[],assigned=plan.assigned||[],history=plan.history||[],activity=plan.activity||[];
    const compact=tab==='near';
    if(!steps.length&&!assigned.length&&!history.length)return;
    if(compact){
      const first=steps[0];
      if(!first&&!assigned.length)return;
      const link=button('','planLink',()=>selectTab('execution'));
      if(first)link.append(element('small','',first.kind));
      link.append(element('span','',first?first.text:'协作中 · '+assigned.length+' 项'),element('small','','执行 ›'));
      panel.append(link);
      return;
    }
    const head=element('div','planHead');
    const stamp=shortTime(plan.at||activity[0]?.at);
    head.append(element('span','',steps.length?'本轮安排':assigned.length?'协作进度':'今天的回合'),
      element('span','',[plan.revision&&steps.length?'第 '+plan.revision+' 版':'',stamp].filter(Boolean).join(' · ')));
    panel.append(head);
    if(plan.progress)panel.append(timelineLine(plan.progress.done+'/'+plan.progress.total,plan.progress.title,'current',true));
    const primary=4;
    for(const [index,step] of steps.slice(0,primary).entries()){
      const style=/插|接回|新要求|待核/.test(step.kind)?'change':index===0?'current':'';
      const label=step.kind==='接下来'&&index>1?'随后':step.kind;
      const sourceTurn=step.ref?.part==='reply'?history.find(r=>r.turn===step.ref.turn):null;
      panel.append(timelineLine(label,step.text,style,compact,step.ref,step.detail,label,originalRequest(sourceTurn)));
      if(!compact&&step.detail)panel.append(element('p','notes',step.detail));
    }
    if(plan.latest&&!compact)panel.append(timelineLine('进展',plan.latest,'',true,plan.latestRef));
    if(plan.reason&&steps.length)panel.append(timelineLine('调整',plan.reason,'change',compact));
    const parts=[];
    if(steps.length>primary)parts.push('后续 '+(steps.length-primary));
    if(assigned.length)parts.push('分工 '+assigned.length);
    if(activity.length)parts.push('进展 '+activity.length);
    if(plan.changes?.length)parts.push('补充 '+plan.changes.length);
    if(!compact&&history.length)parts.push('今天 '+history.length+' 个回合');
    if(!parts.length&&!plan.task&&!steps.some(s=>s.detail))return;
    const fold=element('details');fold.open=!!keepOpen;
    fold.append(element('summary','',parts.join(' · ')||'查看本轮详情'));
    if(plan.task)fold.append(timelineLine('本轮要求',plan.task,'',true,plan.taskRef));
    for(const [i,step] of steps.entries()){
      if(i>=primary)fold.append(timelineLine(step.kind,step.text,'',true,step.ref,step.detail));
      if(step.detail&&(i>=primary||compact))fold.append(element('p','notes',step.detail));
    }
    for(const change of plan.changes||[])fold.append(timelineLine(shortTime(change.at),change.source+' · '+change.text,'change',true,change.ref,'',change.source+'补充'));
    for(const peer of assigned)fold.append(timelineLine(peer.state,[peer.name,peer.queueFact?.position?'序 '+peer.queueFact.position:'',peer.title].filter(Boolean).join(' · '),'',true,null,[peer.id?'记录编号 '+peer.id:'',...(peer.detail||[])].filter(Boolean).join('\n')));
    for(const entry of activity)fold.append(timelineLine(shortTime(entry.at),entry.text,'',true,entry.ref,'','进展详情'));
    if(!compact)for(const row of history){
      const heading=row.phase==='answered'?'已答复':'已中断';
      fold.append(timelineLine(shortTime(row.at),row.title,'',true,row.ref||row.inputRef,'',heading+' · '+shortTime(row.at),originalRequest(row)));
    }
    panel.append(fold);
    panel.scrollTop=position;
  }
  function todayList(rows){
    const log=element('details','todayLog');
    const old=ui.list.querySelector('.todayLog');
    log.open=!!old?.open;
    const active=rows.filter(r=>r.phase==='active').length;
    log.append(element('summary','','今日进展 · '+active+' 个进行中 · '+rows.length+' 个回合'));
    for(const r of rows){
      const state=r.phase==='active'?'回合进行中':r.phase==='answered'?'已答复':'中途停止';
      const context=[shortTime(r.at),r.name,state].join(' · ');
      const pointer=r.note?r.noteSource:r.titleSource;
      const ref=pointer&&(pointer.part==='reply'||pointer.id)?{thread:r.thread,turn:r.turn,part:pointer.part,...(pointer.id&&{id:pointer.id})}:null;
      const original=r.titleSource?.id&&r.titleSource.part==='input'?{
        heading:'原要求',summary:r.title,ref:{thread:r.thread,turn:r.turn,part:'input',id:r.titleSource.id}
      }:null;
      const entry=readingButton({heading:r.phase==='answered'?'答复全文':'本轮进展',ref,context,original,summary:r.note||r.title},'todayButton');
      entry.dataset.turn=r.turn;
      entry.append(element('span','turnTitle',r.title),readArrow(),element('span','dayTag',context));
      log.append(entry);
    }
    return log;
  }
  const projectQueueKeys=[];
  const projectCountKeys=['sent','doing','queued','waiting','done','cancelled'];
  let queueSignature=null;
  function chooseQueueScope(scope){
    if((queueScope||queueShownScope)===scope)return;
    queueScope=scope;queueViewKey=null;queueRequestKey=null;queueSequence++;
    drawQueue([],'正在读取执行事项…');
    void syncQueue(true);
  }
  function drawQueueScopes(active){
    const toolbar=ui.queueScopes;
    const signature=JSON.stringify(queueOptions.map(({key,name})=>[key,name]));
    if(toolbar.dataset.options!==signature){
      toolbar.dataset.options=signature;
      const choices=queueOptions.length?[{key:'chat',name:'本对话'},...queueOptions]:[];
      toolbar.replaceChildren(...choices.map(({key,name})=>{
        const control=button(undefined,'',()=>chooseQueueScope(key));control.dataset.scope=key;
        control.append(element('span','queueScopeName',name));
        if(key!=='chat')control.append(element('small','queueScopePreview'));
        return control;
      }));
      toolbar.hidden=!choices.length;
    }
    const overview=active==='chat'&&queueOptions.length>1;
    toolbar.classList.toggle('queueScopeOverview',overview);
    for(const control of toolbar.children){
      control.setAttribute('aria-pressed',String(control.dataset.scope===active));
      const preview=control.querySelector('.queueScopePreview');
      if(!preview)continue;
      preview.hidden=!overview;
      const counts=queueOptions.find(value=>value.key===control.dataset.scope)?.counts;
      const label=['sent','doing','queued'].every(key=>Number.isSafeInteger(counts?.[key])&&counts[key]>=0)
        ?['已发'+counts.sent,'正在做'+counts.doing,'排队'+counts.queued].join(' · '):'暂不可读';
      if(preview.textContent!==label)preview.textContent=label;
    }
  }
  function drawQueue(rows,message='',project=null){
    if(!options.queueEnabled||!ui?.executionPane)return;
    const active=queueScope||project?.key||queueShownScope;
    drawQueueScopes(active);
    const signature=JSON.stringify([chatId,active,message,project||rows.map(r=>[r.id,r.title,r.displayStatus,r.state,r.phase,r.notice,r.reason,r.after,r.claimedAt,r.enqueuedAt,r.activityAt,r.completedAt,r.completionEvidence,r.caption,r.queueFact,r.backlog,r.backlogPosition,r.stageReceipt,r.progress,r.detailLines])]);
    if(signature===queueSignature)return;
    queueSignature=signature;queueCount=project?project.commands.length:rows.filter(r=>queueBand(r)==='执行顺序'||(r.backlog===undefined&&['排队中','需处理','待核收','待接回'].includes(r.displayStatus))).length;
    const pane=ui.executionPane,content=ui.executionContent,renderKey=chatId+'/'+active;
    const sameView=queueRenderKey===renderKey,position=sameView?pane.scrollTop:0;
    queueRenderKey=renderKey;
    if(message){
      content.replaceChildren(element('p','empty',message));pane.scrollTop=position;
      return;
    }
    pane.setAttribute('aria-label',project?project.name+'执行事项':'当前执行事项');
    const expanded=new Set(sameView?[...content.querySelectorAll('.executionRow .title[aria-expanded="true"]')].map(n=>n.closest('.executionRow').dataset.id):[]);
    if(project){
      const folds=new Set(sameView?[...content.querySelectorAll('details[open][data-queue-fold]')].map(n=>n.dataset.queueFold):[]);
      content.replaceChildren(...projectQueueContent(project,expanded,folds));pane.scrollTop=position;
      return;
    }
    const categories=queueBands(rows);
    const groups=categories.map(status=>{
      const matches=rows.filter(row=>queueBand(row)===status);
      const group=element('section','executionGroup');
      group.setAttribute('aria-label',status);
      const heading=element('h3','',status);
      heading.append(element('span','',matches.length));group.append(heading);
      if(status==='需处理')heading.classList.add('problem');
      if(['已做完','已核历史','待核收','复测已回','阶段回执'].includes(status)&&matches.length){
        const fold=element('details','executionHistory');
        fold.open=!!content.querySelector('[aria-label="'+status+'"] > details')?.open;
        const summary=element('summary');heading.style.display='inline-flex';
        summary.append(heading);fold.append(summary);
        for(const row of matches)fold.append(executionRow(row,expanded.has(row.id)));
        group.replaceChildren(fold);return group;
      }
      for(const row of matches)group.append(executionRow(row,expanded.has(row.id)));
      if(!matches.length)group.append(element('p','empty',status==='执行顺序'?'暂无待处理事项。':'暂无'));
      return group;
    });
    content.replaceChildren(...groups);pane.scrollTop=position;
  }
  // Preserve the receiver's order across delivery states. A delivered item
  // can precede a still-queued one without becoming work in progress.
  function queueBand(row){
    const status=row.displayStatus||row.status,f=row.queueFact;
    if(row.stageReceipt)return '阶段回执';
    if(row.backlog===true)return '执行顺序';
    if(f?.reply&&status==='已核历史')return '复测已回';
    if(row.backlog===false)return status;
    if(f?.order<=5&&['排队中','待核收','待接回'].includes(status))return '执行顺序';
    return status;
  }
  function queueBands(rows){
    const bands=new Set(rows.map(queueBand));
    if(rows.some(r=>typeof r.backlog==='boolean'))bands.add('执行顺序');
    return ['需处理','正在做','执行顺序','排队中','待核收','待接回','阶段回执','复测已回','已做完','已取消','已核历史']
      .filter(label=>bands.has(label)||executionStatuses.includes(label)&&!(label==='排队中'&&bands.has('执行顺序')));
  }
  function executionRow(item,initiallyOpen){
    const status=item.displayStatus,done=status==='已做完',active=status==='正在做';
    const entry=element('section','entry executionRow'),row=element('div','row');
    entry.dataset.id=item.id;
    for(const key of ['state','phase','notice'])if(item[key])entry.dataset[key]=item[key];
    const trigger=button(undefined,'title',()=>expand(!detail));
    const time=done?item.completedAt:active?item.activityAt||item.claimedAt:item.enqueuedAt;
    const fact=item.queueFact;
    const position=item.backlogPosition??(item.backlog===undefined&&!fact?.reply?fact?.position:null);
    const caption=[position?'序 '+position:'',item.caption||status,item.progress,item.reason].filter(Boolean).join(' · ');
    fillCardFace(trigger,item.title,caption,done?'✓':active?'◔':'○',done,active,time);
    trigger.title=item.title;
    if(status==='需处理'||['fail','blocked'].includes(fact?.reply?.result))trigger.querySelector('.rowStatus').classList.add('isProblem');
    row.append(trigger);entry.append(row);
    let detail;
    function expand(open){
      detail?.remove();detail=null;
      trigger.setAttribute('aria-expanded',String(open));
      if(!open)return;
      detail=element('div','detail');
      detail.append(element('p','notes',item.title));
      if(item.reason)detail.append(element('p','notes',item.reason));
      if(done&&item.completionEvidence)detail.append(element('p','notes','完成依据\n'+item.completionEvidence));
      if(item.after?.length)detail.append(element('p','sources','前置事项 · '+item.after.join('、')));
      for(const line of item.detailLines||[])detail.append(element('p','notes',line));
      entry.append(detail);
    }
    expand(initiallyOpen);
    return entry;
  }
  function projectQueueContent(project,expanded,folds){
    const {counts,tasks,commands,unlinked,missing}=project;
    const state=element('dl','queueTotals');
    state.setAttribute('aria-label','当前清单派单统计');
    for(const [key,label] of [['sent','已派单'],['doing','正在做'],['queued','排队中']]){
      const cell=element('div');cell.dataset.count=key;
      cell.append(element('dt','',label),element('dd','',counts[key]));state.append(cell);
    }
    const taskList=element('section','projectQueueSection'),dispatches=element('section','projectQueueSection');
    taskList.append(element('h2','','当前条目'));dispatches.append(element('h2','','派单记录'));
    const taskById=new Map(tasks.map(task=>[task.id,task]));
    const commandById=new Map(commands.map(command=>[command.id,command]));
    const waitingTasks=[],finishedTasks=[];
    for(const task of tasks)(task.status==='已做完'?finishedTasks:waitingTasks).push(task);
    function fold(key,title,count){
      const section=element('details','queueFold');
      section.dataset.queueFold=key;section.open=folds.has(key);
      const summary=element('summary','',title);summary.append(element('span','',count));section.append(summary);
      return section;
    }
    function appendTasks(parent,rows){
      const groups=new Map();
      for(const task of rows){
        if(!groups.has(task.group))groups.set(task.group,[]);
        groups.get(task.group).push(task);
      }
      for(const [group,members] of groups){
        parent.append(element('h3','projectTaskHeading',group));
        for(const task of members){
          const id='task:'+task.id;
          const links=task.commandIds.map(key=>key+' · '+(commandById.get(key)?.status||'暂未读到'));
          const lines=[task.detail,links.length?'对应单号\n'+links.join('\n'):'暂无对应单号',typeof task.source==='string'?task.source:task.source?.path,task.source?.evidence].filter(Boolean);
          parent.append(executionRow({id,title:task.title,displayStatus:task.status,reason:task.role,detailLines:lines},expanded.has(id)));
        }
      }
    }
    if(!tasks.length)taskList.append(element('p','empty','暂无条目'));
    appendTasks(taskList,waitingTasks);
    if(finishedTasks.length){
      const closed=fold('tasks-done','已做完',finishedTasks.length);
      appendTasks(closed,finishedTasks);taskList.append(closed);
    }
    function commandRow(command){
      const id='command:'+command.id,route=[command.sender,command.recipient].filter(Boolean).join(' → ');
      const titles=(command.tasks||[]).map(taskId=>taskById.get(taskId)?.title).filter(Boolean);
      const lines=['单号 '+command.id,...(command.factLines||[]),command.sent?'已派送'+(command.sentBasis?' · '+command.sentBasis:''):'未确认派送',command.detail,
        titles.length?'对应条目\n'+titles.join('\n'):''].filter(Boolean);
      return executionRow({id,title:command.title,displayStatus:command.status,caption:command.caption,queueFact:command.queueFact,reason:route,detailLines:lines,
        completedAt:command.time,activityAt:command.time,enqueuedAt:command.time},expanded.has(id));
    }
    for(const label of queueBands(commands)){
      const matches=commands.filter(command=>queueBand(command)===label);
      if(!matches.length&&!executionStatuses.includes(label))continue;
      const group=['已做完','已取消','已核历史','待核收','复测已回'].includes(label)?fold('commands-'+label,label,matches.length):element('section','executionGroup');
      group.setAttribute('aria-label',label);
      if(group.tagName!=='DETAILS'){
        const heading=element('h3','',label);heading.append(element('span','',matches.length));group.append(heading);
      }
      for(const command of matches)group.append(commandRow(command));
      if(!matches.length&&group.tagName!=='DETAILS')group.append(element('p','empty','暂无'));
      dispatches.append(group);
    }
    const result=[state];
    for(const {requestId,people} of project.receipts||[]){
      const returned=people.reduce((sum,p)=>sum+p.pass+p.fail+p.blocked,0);
      if(!returned)continue;
      const receipts=fold('receipts-'+requestId,'复测已回',returned);
      receipts.append(element('p','notes',requestId+' · 含未关联单，按派单号去重'));
      for(const person of people){
        const {name,total,arrived,started,pass,fail,blocked}=person;
        receipts.append(element('p','notes',name+' · 送达 '+arrived+'/'+total+' · 正在做 '+started+'\n复测 '+(pass+fail+blocked)+' · 通过 '+pass+' · 未通过 '+fail+' · 待解阻 '+blocked));
      }
      receipts.append(element('p','notes','仅统计本轮技术复测，工程完成以原清单为准。'));
      result.push(receipts);
    }
    result.push(dispatches,taskList);
    if(unlinked.length){
      const outside=fold('unlinked','尚未关联的派单',unlinked.length);
      for(const command of unlinked)outside.append(commandRow(command));
      result.push(outside);
    }
    if(missing.length)result.push(element('p','notes','暂未读到的单号\n'+missing.join('\n')));
    for(const warning of project.warnings||[])result.push(element('p','notes',warning));
    return result;
  }
  function validQueueProject(project){
    if(!projectQueueKeys.includes(project?.key)||typeof project.name!=='string'||
      !projectCountKeys.every(key=>Number.isSafeInteger(project.counts?.[key])&&project.counts[key]>=0))return false;
    const records=(rows,verify)=>Array.isArray(rows)&&rows.every(row=>
      typeof row?.id==='string'&&typeof row.title==='string'&&typeof row.status==='string'&&verify(row));
    const strings=rows=>Array.isArray(rows)&&rows.every(value=>typeof value==='string');
    const command=row=>typeof row.sent==='boolean'&&(isQueueStatus(row.status)||row.status==='已取消')&&
      (row.tasks===undefined||strings(row.tasks));
    return records(project.tasks,row=>typeof row.group==='string'&&typeof row.role==='string'&&strings(row.commandIds))&&
      records(project.commands,command)&&records(project.unlinked,command)&&strings(project.missing)&&
      (project.warnings===undefined||strings(project.warnings));
  }
  async function syncQueue(force=false,onMount=false){
    // Only prime the selected project's small, read-only snapshot once on
    // mount. Hidden heartbeats still skip all reads, including chat history.
    const prime=onMount&&document.hidden&&projectQueueKeys.includes(projectId)&&!queueScope;
    const summary=options.preferNear&&tab==='near'&&!!projectId;
    if(!options.queueEnabled||!ui?.executionPane||(!summary&&tab!=='execution')||!chatId||collapsed||(document.hidden&&!prime)||!overviewPermitted())return;
    const id=chatId,ownEpoch=epoch,scope=queueScope,key=id+'/'+queueVersion+'/'+scope;
    if(queueRequestKey===key||(!force&&queueViewKey===key))return;
    queueRequestKey=key;
    const sequence=++queueSequence;
    const current=()=>sequence===queueSequence&&ownEpoch===epoch&&id===selectedChat()&&scope===queueScope&&tab===(summary?'near':'execution')&&!disposed;
    try{
      const result=await request('queue-state',scope?{scope}:prime?{scope:projectId}:{});
      if(!current()||key!==id+'/'+queueVersion+'/'+scope)return;
      if(result?.threadId!==id||!Array.isArray(result.items)||!result.items.every(row=>
        typeof row?.id==='string'&&typeof row.title==='string'&&(!row.target||row.target===id)&&isQueueStatus(row.displayStatus)))throw Error('执行事项状态不完整');
      const route=result.localTarget;
      if(!threadProject(id)&&route?.id===id&&route.board==='thread-'+id&&route.automatic===true){
        allowed.add(id);options.threadProjects[id]=route.board;options.projectNames[route.board]=route.title;
        options.targets=options.targets.filter(t=>t.id!==id).concat(route);
        schedule();return;
      }
      const project=result.project||null;
      if((project&&!validQueueProject(project))||(scope&&scope!==(project?.key||'chat')))throw Error('执行项目状态不匹配');
      const choices=result.options||[];
      if(!Array.isArray(choices)||!choices.every(value=>value?.key==='chat'||
        (projectQueueKeys.includes(value?.key)&&typeof value.name==='string')))throw Error('执行项目范围不完整');
      queueOptions=choices.filter((value,index)=>value.key!=='chat'&&choices.findIndex(item=>item.key===value.key)===index);
      queueShownScope=project?.key||'chat';
      queueViewKey=key;
      drawPlan(result.plan);
      liveActivity={current:result.items.find(i=>i.displayStatus==='正在做'),step:result.plan?.steps?.[0],reason:result.plan?.reason};
      if(directionOpen)updateRoadNow();
      if(data?.roadmap&&Object.hasOwn(result,'readback')&&data.roadmap.thread===chatId){
        const r=result.readback;
        if((!r||r.thread===chatId&&r.board===projectId)&&JSON.stringify(r)!==JSON.stringify(data.roadmap.receipt)){
          data.roadmap.receipt=r;directionHeader();
          const status=ui.list.querySelector('.directionReceipt');
          if(status){status.textContent=receiptText(data.roadmap,true);status.title='当前版本 '+data.roadmap.version+(r?'\n上次读取 '+r.version:'');}
        }
      }
      if(summary){
        const count=project?.counts.doing??result.items.filter(r=>r.displayStatus==='正在做').length;
        const problems=result.items.filter(r=>r.displayStatus==='需处理').length;
        ui.activity.hidden=directionOpen||(!problems&&!!ui.workPlan.querySelector('.planLink'))||(!count&&!problems);
        ui.activity.textContent=[count?'正在做 '+count+' 项':'',problems?'需处理 '+problems+' 项':''].filter(Boolean).join(' · ')+'  ›';
      }else{
        drawQueue(result.items,'',project);
        restorePosition();
      }
    }catch{if(current()){
      queueViewKey=null;
      drawPlan(null);
      if(summary){liveActivity={error:true};if(directionOpen)updateRoadNow();ui.activity.hidden=directionOpen;ui.activity.textContent='执行信息暂不可读 · 查看';}
      else drawQueue([],'执行事项暂不可读，请刷新。');
    }}
    finally{
      if(sequence===queueSequence){
        queueRequestKey=null;
        // A heartbeat starts queue-state before syncChanges checks pending.
        // Drain the original change batch after that read, including in 近期.
        if(current()&&!coveredByPopup())void syncChanges();
      }
    }
  }
  function lock(value){busy=value;if(!ui)return;for(const node of shadow.querySelectorAll('button[data-operation]'))node.disabled=value||(node.dataset.overview==='true'?!overviewPermitted()||!overview:!permitted()||!data);ui.newTitle.disabled=value||!permitted()||!data;if(value)ui.saveState.textContent='正在保存…';else if(ui.saveState.textContent==='正在保存…')ui.saveState.textContent='';ui.saveState.hidden=!ui.saveState.textContent;}
  function acceptState(next){
    if(!next||next.project?.id!==projectId){data=null;editing=null;render();throw new Error('返回的项目与当前项目不一致，请刷新后重试。');}
    if(!Array.isArray(next.items)||typeof next.revision!=='string'){data=null;editing=null;render();throw new Error('记录格式无法识别，请刷新核对。');}
    data=next;
  }
  async function refresh(){
    if(editOpen())return false;
    if(tab==='execution')return syncQueue(true);
    if(tab==='near'&&options.preferNear)void syncQueue(true);
    if(isGlobalTab())return loadOverview();
    return loadBoard();
  }
  async function loadBoard(){
    if(!permitted()||busy)return false;closeItemMenu();const ownEpoch=epoch;loadedEpoch=epoch;error('');
    try{const result=await request('state');if(disposed||ownEpoch!==epoch||editOpen())return false;acceptState(result);render();return true;}catch(e){if(!disposed&&ownEpoch===epoch)error(e.message);return false;}
  }
  async function action(body){
    if(busy||!permitted())return false;if(!data){error('尚未读到项目记录，请刷新。');return false;}
    closeItemMenu();detailSequence++;const ownEpoch=epoch;lock(true);error('');
    try{const result=await request('action',{...body,revision:body.revision??data.revision});if(disposed||ownEpoch!==epoch)return false;acceptState(result);
      if(body.action==='create'&&body.roadmap)newDirection=null;
      if(body.action==='steps'&&editing?.id===body.id){
        const fresh=data.items.find(item=>item.id===body.id);
        editing=fresh?{...editing,cardVersion:fresh.cardVersion,steps:fresh.steps,implementationPlan:fresh.implementationPlan,sourceRevision:fresh.sourceRevision??data.revision}:null;
      }else editing=null;
      render();ui.saveState.textContent='已保存';ui.saveState.hidden=isGlobalTab();return true;}
    catch(e){if(!disposed&&ownEpoch===epoch)error(e.message);return false;}
    finally{if(!disposed&&ownEpoch===epoch){lock(false);if(isGlobalTab())void loadOverview();}}
  }
  async function openDetail(item,editable=false){
    if(!permitted()||busy||newDirection)return;
    if(editing?.id===item.id&&editing.editable===editable&&!editable){editing=null;detailSequence++;render();return;}
    const sequence=++detailSequence,ownEpoch=epoch;error('');
    try{const result=await request('detail',{id:item.id});if(disposed||sequence!==detailSequence||ownEpoch!==epoch)return;editing={...result,editable,sourceRevision:item.sourceRevision??data.revision};render();}
    catch(e){if(!disposed&&ownEpoch===epoch)error(e.message);}
  }
  const ownerOf=item=>options.targets.find(t=>(item.labels||[]).includes('thread-owner-'+t.id));
  function threadPicker(item,fromOverview){
    const picker=element('details','threadPicker');
    const current=ownerOf(item);
    const summary=element('summary','',item.board==='work'||item.id.startsWith('work/')?'关联项目对话':'移到对话');
    const search=element('input');search.type='search';search.placeholder='搜索对话或清单';search.setAttribute('aria-label','搜索目标对话');
    const list=element('div','threadChoices');
    function filter(){
      list.replaceChildren();
      const query=search.value.trim().toLocaleLowerCase();
      const choices=item.availableTargets===undefined?options.targets:item.availableTargets;
      if(!choices){list.append(element('p','notes','暂时无法核对可用聊天，请重新打开详情。'));return;}
      for(const target of choices){
        const name=options.projectNames[target.board]||'';
        if(!(name+' '+target.title+' '+target.id).toLocaleLowerCase().includes(query))continue;
        const choice=button(target.title,'',()=>{
          if(!picker.isConnected||busy||(fromOverview?overviewDetail:editing)!==item)return;
          const change={action:'assign',targetThread:target.id};
          if(fromOverview)void applyOverviewAction(item.source,change);
          else void action({...change,id:item.id,revision:item.sourceRevision,cardVersion:item.cardVersion});
        });
        choice.disabled=target.id===current?.id;
        choice.append(element('small','',(target.automatic?'本机对话 · '+target.id.slice(-8):name)+(choice.disabled?' · 当前归属':'')));
        list.append(choice);
      }
      if(!list.childElementCount)list.append(element('p','notes','没有匹配的对话'));
    }
    search.addEventListener('input',filter);filter();
    picker.append(summary,search,list);
    if(current){
      const share=button(item.board==='work'||item.id.startsWith('work/')?'解除项目关联':'移回原项目共享','',()=>{
        if(!picker.isConnected||busy||(fromOverview?overviewDetail:editing)!==item)return;
        if(fromOverview)void applyOverviewAction(item.source,{action:'share'});
        else void action({action:'share',id:item.id,cardVersion:item.cardVersion,revision:item.sourceRevision});
      });
      picker.append(share);
    }
    return picker;
  }
  function planEditor(item,fromOverview){
    const steps=item.steps||[], section=element('section','planSteps');
    const editable=!completed(item)&&!(item.implementationPlan&&!steps.length);
    const save=next=>{
      if(!section.isConnected||busy||(fromOverview?overviewDetail:editing)!==item)return;
      const change={action:'steps',steps:next,cardVersion:item.cardVersion};
      if(fromOverview)void applyOverviewAction(item.source,change);
      else void action({...change,id:item.id,revision:item.sourceRevision});
    };
    if(steps.length){
      section.append(element('strong','','执行步骤 · '+steps.filter(s=>s.done).length+'/'+steps.length));
      const list=element('ol');
      for(const [index,step] of steps.entries()){
        const row=element('li');
        row.dataset.done=String(step.done);
        if(editable){
          const toggle=button((step.done?'✓ ':'○ ')+step.text,'',()=>save(steps.map((s,i)=>i===index?{...s,done:!s.done}:s)));
          toggle.setAttribute('aria-pressed',String(step.done));
          toggle.dataset.operation='step';
          if(fromOverview)toggle.dataset.overview='true';
          row.append(toggle);
        }else row.textContent=(step.done?'✓ ':'○ ')+step.text;
        list.append(row);
      }
      section.append(list);
    }else if(item.implementationPlan){
      section.append(element('strong','','执行计划'),element('p','notes',item.implementationPlan));
    }
    if(editable){
      const editor=element('details');
      const input=element('textarea');input.rows=4;input.maxLength=10050;
      input.setAttribute('aria-label','执行步骤，每行一项');input.placeholder='每行一项，按执行顺序填写';
      input.value=steps.map(s=>s.text).join('\n');
      const commit=button('保存步骤','',()=>{
        const lines=input.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
        const available=[...steps];
        const next=lines.map(text=>{
          const index=available.findIndex(s=>s.text===text);
          return {text,done:index>=0?available.splice(index,1)[0].done:false};
        });
        save(next);
      });
      commit.dataset.operation='saveSteps';
      if(fromOverview)commit.dataset.overview='true';
      editor.append(element('summary','',steps.length?'编辑步骤':'添加执行步骤'),input,commit);
      section.append(editor);
    }
    return section;
  }
  // The direction view is another view of the original cards, never a second board.
  let directionOpen=false,returnTab='near',newDirection=null,directionScroll=0,liveActivity=null;
  // Keep the original storage keys, draft namespaces and card labels.
  const tabLabels={execution:'执行',near:'近期',far:'中期',ideas:'远期',work:'工作',overview:'总待办'};
  const levelLabel=value=>value==='中期'?'中期阶段':value==='远期'?'中期事项':value;
  const roleOf=item=>['本期目标','中期','远期','待排期'].find(v=>item.labels.includes(v))||'近期';
  const parentOf=item=>item.labels.find(v=>v.startsWith('上级-'))?.slice(3)||'';
  const structural=item=>item.directionOwner&&['本期目标','中期'].includes(roleOf(item));
  const ownCards=()=>data?.items.filter(i=>i.directionOwner&&!completed(i))||[];
  const directionKey=()=>chatId&&'project-notes/roadmap/'+projectId+'/'+chatId;
  function receiptText(plan,full=false){
    const r=plan?.receipt;
    if(!r)return full?'还没有管理入口读取本版的记录。':'未见回执';
    const current=r.version===plan.version;
    if(!full)return current?'本版已读':'待重读';
    const at=new Date(r.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    const phase=({start:'启动',resume:'接续',correction:'纠正',finish:'交付'})[r.phase]||'管理入口';
    return (current?'管理入口已读本版':'有新修改，等待重读')+' · '+at+' '+phase+'读取。执行进展见实际记录。';
  }
  function directionHeader(){
    const plan=data?.roadmap,b=ui.direction;
    b.hidden=!plan||!['near','execution'].includes(tab)||!permitted();
    if(b.hidden)return;
    const changed=!!plan.receipt&&plan.receipt.version!==plan.version;
    const caption=plan.unavailable?'方向暂不可读':plan.goal?receiptText(plan):plan.attention?.length?'待核对':'设置目标';
    const summary=element('span','directionMeta');
    summary.append(element('span','',directionOpen?'‹ 返回清单':plan.goal?'本期目标':'项目方向'),
      element('span',changed?'problem':'',caption+(directionOpen?'':'  ›')));
    b.replaceChildren(summary);
    b.setAttribute('aria-expanded',String(directionOpen));
    if(plan.goal&&!directionOpen&&tab!=='execution'){
      const name=element('strong','',plan.goal.title);name.title=plan.goal.title;b.append(name);
      const next=plan.next;
      const hint=next?'建议 · '+next.title:plan.waiting?.length?'等待 '+plan.waiting.length+' 项':plan.attention?.[0];
      if(hint)b.append(element('span','directionHint',hint));
    }
  }
  function openDirection(open){
    if(busy||!permitted())return;
    closeItemMenu();closeReader(false);detailSequence++;editing=null;newDirection=null;
    if(open){
      returnTab=tab;directionScroll=ui.list.scrollTop;
      if(tab!=='near')selectTab('near');
      directionOpen=true;
    }else{
      directionOpen=false;
      if(returnTab!=='near'){selectTab(returnTab);return;}
    }
    render();ui.list.scrollTop=open?0:directionScroll;
  }
  function roadmapFields(form,item,initial){
    const type=element('select'),upper=element('select');
    const a=element('label','','所属层级'),b=element('label','','上级原卡');
    type.setAttribute('aria-label','所属层级');upper.setAttribute('aria-label','上级原卡');
    for(const level of ['本期目标','中期','近期','远期','待排期']){
      const option=element('option','',levelLabel(level));
      option.value=level;type.append(option);
    }
    const cards=ownCards().filter(c=>c.id!==item?.id);
    const prior=parentOf(item||{labels:[]});
    type.value=initial?.level||roleOf(item||{labels:[]});
    const rebuild=id=>{
      const parentType=type.value==='中期'?'本期目标':type.value==='近期'?'中期':null;
      b.hidden=!parentType;upper.disabled=!parentType;upper.required=type.value==='中期';
      const none=element('option','',upper.required?'请选择本期目标':'未关联 · 独立事项');none.value='';
      upper.replaceChildren(none);
      if(!parentType)return;
      for(const p of cards.filter(r=>roleOf(r)===parentType)){
        const option=element('option','',p.title+' · '+p.id);
        option.value=p.id;upper.append(option);
      }
      if(id&&![...upper.options].some(o=>o.value===id)){
        const missing=element('option','','原关联待核 · '+id);missing.value=id;upper.append(missing);
      }
      upper.value=id||'';
    };
    let reselected=false;
    rebuild(initial?.parent??prior);
    type.addEventListener('change',()=>{reselected=true;rebuild('');});
    upper.addEventListener('change',()=>{reselected=true;});
    a.append(type);b.append(upper);form.append(a,b);
    const value=()=>{
      const parent=upper.disabled?'':upper.value;
      const parentVersion=parent?(!reselected&&initial?.parent===parent&&initial.parentVersion||cards.find(r=>r.id===parent)?.cardVersion):undefined;
      return {board:projectId,thread:threadId,level:type.value,parent,parentVersion};
    };
    return {value,changed:()=>type.value!==roleOf(item)||value().parent!==prior};
  }
  function startDirection(level,parent){
    if(busy||!permitted())return;
    const key=directionKey();let draft;
    try{draft=JSON.parse(recall(key)||'null');}catch{}
    newDirection=draft||{title:'',description:'',revision:data.revision,roadmap:{level,parent:parent?.id,parentVersion:parent?.cardVersion}};
    editing=null;detailSequence++;render();ui.list.scrollTop=0;
  }
  function createDirection(){
    const form=element('form','detail newDirection'),key=directionKey(),draft=newDirection;
    form.append(element('strong','',draft.title?'继续新建':'新建原卡'));
    const title=element('input');title.required=true;title.maxLength=200;title.placeholder='要实现什么？';title.value=draft.title;
    title.setAttribute('aria-label','新卡标题');
    const description=element('textarea');description.rows=4;description.maxLength=12000;description.value=draft.description;
    description.placeholder='验收条件、边界或原始资料位置';description.setAttribute('aria-label','验收条件与来源');
    form.append(title,description);
    const fields=roadmapFields(form,null,draft.roadmap);
    const store=()=>{
      if(!form.isConnected||key!==directionKey())return;
      Object.assign(draft,{title:title.value,description:description.value,roadmap:fields.value()});
      remember(key,JSON.stringify(draft));
    };
    form.addEventListener('input',store);form.addEventListener('change',store);
    const actions=element('div','detailActions'),save=button('保存原卡');save.type='submit';save.dataset.operation='create-direction';
    actions.append(save,button('取消','',()=>{remember(key,'');newDirection=null;render();}));form.append(actions);
    if(draft.revision!==data.revision)form.append(element('p','problem','清单有更新，请核对层级并重新选择上级。'));
    form.addEventListener('submit',async e=>{
      e.preventDefault();if(!form.isConnected||newDirection!==draft||!permitted()||busy)return;
      store();const text=recall(key);
      const ok=await action({action:'create',kind:'task',title:title.value.trim(),description:description.value,roadmap:fields.value()});
      if(ok&&recall(key)===text){remember(key,'');if(directionOpen&&key===directionKey())render();}
    });
    return form;
  }
  function updateRoadNow(){
    const node=ui.list.querySelector('.directionNow');if(!node)return;
    const actual=liveActivity?.current,step=liveActivity?.step;
    node.textContent=liveActivity?.error?'执行记录暂不可读':actual?'正在做 · '+actual.title:step?step.kind+' · '+step.text:liveActivity?'暂无本对话开工记录':'正在核对执行记录…';
    if(actual?.originCard){
      const match=ownCards().find(i=>projectId+'/'+i.id===actual.originCard);
      node.textContent+='\n原卡 '+actual.originCard+(match&&actual.originVersion&&match.cardVersion!==actual.originVersion?' · 版本已变，待核对':'');
    }
    const reason=liveActivity?.reason;
    if(reason)node.textContent+='\n调整依据 · '+reason;
  }
  function renderDirection(){
    const plan=data.roadmap,card=id=>ownCards().find(i=>i.id===id),rows=[],openFolds=new Set([...ui.list.querySelectorAll('details[open][data-path]')].map(x=>x.dataset.path));
    const heading=(label,link,handler)=>{
      const h=element('div','directionHeading');h.append(element('strong','',label));
      if(link)h.append(button(link,'',handler));return h;
    };
    const group=(label,id,expanded=false)=>{
      const f=element('details','directionFold');f.dataset.path=id;f.open=openFolds.has(id)||expanded;f.append(element('summary','',label));return f;
    };
    const target=card(plan.goal?.id);
    if(newDirection)rows.push(createDirection());
    else rows.push(heading('项目方向',recall(directionKey())?'继续新建':'＋ 新建',()=>startDirection(target?'中期':'本期目标',target)));
    if(plan.unavailable)rows.push(element('p','problem','方向摘要暂不可读，原卡仍可查看。'));
    if(target){
      const hero=element('section','directionGoal');
      hero.append(itemRow(target,false,'本期目标'));
      if(!editing&&plan.goal.acceptance)hero.append(element('p','directionAcceptance',plan.goal.acceptance));
      rows.push(hero);
    }else if(!plan.unavailable)rows.push(element('p','directionText','本对话还没有明确的本期目标。可新建，或编辑下方原卡设置层级。'));
    const status=element('p','directionReceipt',receiptText(plan,true));
    status.title='当前版本 '+(plan.version||'未知')+(plan.receipt?.version?'\n上次读取 '+plan.receipt.version:'');
    if(!plan.unavailable)rows.push(status);
    if(!newDirection){
      const now=element('div','directionNow');
      rows.push(heading('工作进展','查看执行',()=>{directionOpen=false;selectTab('execution');}),now);
      if(plan.next)rows.push(element('p','directionText','建议下一步 · '+plan.next.title+'\n'+[plan.next.stageTitle,plan.next.reason].filter(Boolean).join(' · ')));
    }
    const waiting=[...(plan.waiting||[])],alerts=plan.attention||[];
    for(const i of ownCards()){
      if(waitKind(i)&&!waiting.some(r=>r.id===i.id))waiting.push({id:i.id,title:i.title,reason:waitKind(i),condition:i.nextAction});
    }
    if(waiting.length||alerts.length){
      const f=group('待决定与阻点 · '+(waiting.length+alerts.length),'attention');
      for(const label of alerts)f.append(element('p','directionText',label));
      for(const entry of waiting)f.append(element('p','directionText',[entry.title,entry.reason,entry.condition].filter(Boolean).join(' · ')));
      rows.push(f);
    }
    const used=new Set(target?[target.id]:[]);
    const stages=(plan.stages||[]).filter(x=>card(x.id));
    if(target){
      rows.push(heading('中期阶段 · '+stages.length,newDirection?'':'＋ 阶段',()=>startDirection('中期',target)));
      if(!stages.length)rows.push(element('p','directionText','还没有关联阶段。'));
    }
    for(const stage of stages){
      const parent=card(stage.id),children=ownCards().filter(i=>roleOf(i)==='近期'&&parentOf(i)===stage.id);
      const branch=element('section','directionStage');
      used.add(stage.id);
      const progress=element('div','stageProgress');
      const bar=element('progress');bar.max=stage.total||1;bar.value=stage.done;bar.setAttribute('aria-label','近项完成数');
      progress.append(bar,element('span',stage.review?'problem':'',(stage.review?'待验收 · ':'')+stage.done+'/'+stage.total));
      branch.append(progress,itemRow(parent,false,'中期阶段'));
      for(const i of children){
        used.add(i.id);const node=itemRow(i,false);node.classList.add('childCard');branch.append(node);
      }
      if(!newDirection)branch.append(button('＋ 近期事项','addChild',()=>startDirection('近期',parent)));
      rows.push(branch);
    }
    const rest=ownCards().filter(i=>!used.has(i.id));
    if(rest.length){
      const f=group('未关联 · '+rest.length,'loose',rest.some(i=>i.id===editing?.id)||!target);
      for(const i of rest)f.append(itemRow(i,false,levelLabel(roleOf(i))));rows.push(f);
    }
    const unavailable=data.items.filter(i=>!i.directionOwner&&!completed(i)&&i.kind==='task');
    if(unavailable.length)rows.push(element('p','directionText',unavailable.length+' 项来自其他清单或缺少本对话归属，请从原清单核对。'));
    ui.list.replaceChildren(...rows);updateRoadNow();
  }

  function detailForm(item,fromOverview=false){
    const form=element(item.editable?'form':'div','detail');form.setAttribute('aria-label',item.editable?'编辑事项':'事项详情');
    const cardKey=item.id.includes('/')?item.id:(fromOverview?item.source.board:projectId)+'/'+item.id;
    const editKey='project-notes/edit/'+chatId+'/'+cardKey;
    let title,description,waiting,next,link,workGroup;
    const local=!fromOverview&&data?.items.find(c=>c.id===item.id&&c.directionOwner);
    if(item.editable){
      const titleLabel=element('label','','标题');title=element('input');title.value=String(item.title||'');title.maxLength=200;title.required=true;titleLabel.append(title);form.append(titleLabel);
      const descriptionLabel=element('label','','原话与下一步');description=element('textarea');description.value=String(item.description||'');description.rows=5;description.maxLength=12000;descriptionLabel.append(description);form.append(descriptionLabel);
      if(item.kind==='task'){
        waiting=element('select');waiting.setAttribute('aria-label','等待原因');
        for(const kind of ['',...waitKinds]){
          const option=element('option','',kind||'无需等待');option.value=kind;waiting.append(option);
        }
        waiting.value=waitKind(item);
        next=element('input');next.maxLength=350;next.value=item.next_action||'';
        next.placeholder='下一步或触发条件';next.setAttribute('aria-label','下一步或触发条件');
        const waitLabel=element('label','','等待或暂停');waitLabel.append(waiting);
        const condition=element('label','');condition.append(next);
        form.append(waitLabel,condition);
      }
      let draft;
      try{draft=JSON.parse(recall(editKey)||'null');}catch{}
      if(draft){
        title.value=draft.title;description.value=draft.description;
        if(waiting){waiting.value=draft.waitFor||'';next.value=draft.nextAction||'';}
        if(draft.version!==item.cardVersion){
          item.cardVersion=draft.version;
          form.append(element('p','problem','保存版本已更新。请点「对照最新」核对草稿。'));
        }
      }
      if(local&&!completed(item))link=roadmapFields(form,item,draft?.roadmap);
      if(workMember(item)&&!completed(item)){
        const label=element('label','','工作分组');workGroup=element('input');workGroup.maxLength=60;
        workGroup.value=draft?.workGroup??item.work_group??'';workGroup.placeholder='例如，设计评审';label.append(workGroup);form.append(label);
      }
      if(waiting){
        const labelWait=()=>{
          const paused=waiting.value==='暂缓';
          next.placeholder=paused?'恢复条件或下次复核时间':'下一步或触发条件';
          next.parentNode.replaceChildren(paused?'恢复条件 · 选「无需等待」可恢复':'下一步或触发条件',next);
        };
        labelWait();waiting.addEventListener('change',labelWait);
      }
      const storeEdit=()=>remember(editKey,JSON.stringify({
        version:item.cardVersion,title:title.value,description:description.value,waitFor:waiting?.value,nextAction:next?.value,roadmap:link?.value(),workGroup:workGroup?.value
      }));
      form.addEventListener('input',storeEdit);form.addEventListener('change',storeEdit);
    }else{
      if(local){
        const id=parentOf(item),p=ownCards().find(c=>c.id===id);
        form.append(element('p','notes',[levelLabel(roleOf(item)),p?'上级 · '+p.title:id?'上级待核 · '+id:roleOf(item)==='本期目标'?'':'未关联'].filter(Boolean).join(' · ')));
        if(!completed(item))form.append(button(waitKind(item)==='暂缓'?'编辑或恢复事项':'编辑层级与安排','',()=>openDetail(item,true)));
      }
      if(item.work_source){
        const removed=item.work_removed&&!item.work_ack;
        if(removed||item.work_proposal){
          form.append(element('p','problem',removed?'桌面原文已移除，卡片仍保留。':'桌面和原卡有不同改动。'));
          if(!removed)form.append(element('p','notes','文本新版 · '+item.work_proposal));
          const choices=element('div','detailActions');
          const resolve=choice=>{
            if(!form.isConnected||busy)return;
            const change={action:'resolveWork',choice};
            if(fromOverview)void applyOverviewAction(item.source,change);
            else void action({...change,id:item.id,revision:item.sourceRevision,cardVersion:item.cardVersion});
          };
          if(!removed)choices.append(button('采用文本','',()=>resolve('text')));
          choices.append(button('保留原卡','',()=>resolve('keep')));form.append(choices);
        }else if(!item.work_removed)form.append(element('p','notes','待办.txt · '+item.work_text));
      }
      if(item.nextAction)form.append(element('p','next',item.nextAction));
      if(!item.work_source||item.description)form.append(element('p','notes',(item.work_source?'卡片说明 · ':'')+(item.description||'没有附加说明。')));
    }
    if(!item.editable&&item.kind==='task'&&(!completed(item)||item.implementationPlan))form.append(planEditor(item,fromOverview));
    if(item.receiptError)form.append(element('p','notes',item.receiptError));
    if(item.receipts?.length){
      const history=element('details','executionHistory');
      history.append(element('summary','','执行记录 · '+item.receipts[0].status));
      for(const receipt of item.receipts){
        history.append(element('p','sources',receipt.status+' · '+receipt.id));
        if(receipt.evidence)history.append(element('p','notes',receipt.evidence));
      }
      form.append(history);
    }
    if(item.implementationNotes){
      const notes=element('details','historyNotes');
      notes.append(element('summary','','更新与验收记录'),element('p','notes',item.implementationNotes));
      form.append(notes);
    }
    if(item.references?.length){
      const sources=element('details','sources');
      sources.append(element('summary','','来源 · '+(options.targets.find(t=>item.references.includes('codex://threads/'+t.id))?.title||'原始记录')),
        element('p','notes',item.references.join('\n')));
      form.append(sources);
    }
    const assigned=ownerOf(item);
    if(assigned)form.append(element('p','notes','归属对话 · '+assigned.title));
    if(!item.editable&&options.targets.length&&!options.solo)form.append(threadPicker(item,fromOverview));
    const actions=element('div','detailActions');
    if(item.editable){
      const save=button('保存修改');save.type='submit';save.dataset.operation='save';if(fromOverview)save.dataset.overview='true';actions.append(save);
      const compare=button('对照最新','',async()=>{
        if(!form.isConnected||busy)return;
        try{
          const latest=fromOverview?await request('overview-detail',{board:item.source.board,id:item.id}):await request('detail',{id:item.id});
          if(!form.isConnected)return;
          const view=element('div','notes');
          view.append(element('p','','当前保存的标题 · '+latest.title),element('p','',latest.description||'没有附加说明。'));
          const adopt=button('保留输入，按此版本保存','',()=>{
            item.cardVersion=latest.cardVersion;view.remove();compare.disabled=false;
            form.requestSubmit();
          });
          view.append(adopt);form.append(view);compare.disabled=true;
        }catch(e){if(form.isConnected)form.append(element('p','notes',e.message));}
      });
      actions.append(compare);
      form.addEventListener('submit',event=>{
        event.preventDefault();if(!form.isConnected||(fromOverview?overviewDetail:editing)!==item)return;
        const change={action:'edit',cardVersion:item.cardVersion,title:title.value,description:description.value};
        if(waiting&&(waiting.value!==waitKind(item)||next.value!==(item.next_action||''))){
          change.waitFor=waiting.value;change.nextAction=next.value.trim();
        }
        if(link?.changed())change.roadmap=link.value();
        if(workGroup&&workGroup.value.trim()!==(item.work_group||''))change.workGroup=workGroup.value.trim();
        const text=recall(editKey);
        const saved=fromOverview?applyOverviewAction(item.source,change):action({id:item.id,revision:item.sourceRevision,...change});
        saved.then(ok=>{if(ok&&recall(editKey)===text)remember(editKey,'');});
      });
    }
    actions.append(button(item.editable?'取消':'收起详情','',()=>{
      if(item.editable)remember(editKey,'');
      if(fromOverview){overviewKey=null;overviewDetail=null;overviewSequence++;renderOverview();}
      else{editing=null;detailSequence++;render();}
    }));form.append(actions);
    return form;
  }
  const {completed,group,actions:menuActions,draftKey,remember,recall}=makeRules();
  const inputKey=()=>draftKey(threadId,tab);
  const restoreInput=()=>{ui.newTitle.value=recall(inputKey());};
  function closedSummary(items){
    const cancelled=items.filter(item=>item.status==='已取消').length;
    return '已完成 '+(items.length-cancelled)+(cancelled?' · 已取消 '+cancelled:'');
  }
  const category=item=>item.labels?.includes('待排期')?'待排期':levelLabel(roleOf(item));
  function closeItemMenu(restoreFocus=false){
    const previous=openMenu;if(!previous)return;
    openMenu=null;ui.menu.hidden=true;ui.menu.replaceChildren();previous.trigger.setAttribute('aria-expanded','false');
    if(restoreFocus&&previous.trigger.isConnected&&(previous.fromOverview?overviewPermitted():permitted())&&!collapsed)previous.trigger.focus({preventScroll:true});
  }
  function positionItemMenu(menu,trigger,point){
    const panel=shell.getBoundingClientRect(),anchor=trigger.getBoundingClientRect(),box=menu.getBoundingClientRect(),gap=6;
    const x=point?.x??anchor.left,y=point?.y??anchor.bottom;
    const left=Math.max(gap,Math.min(x-panel.left+3,panel.width-box.width-gap));
    const below=y-panel.top+gap,above=(point?.y??anchor.top)-panel.top-box.height-gap;
    const top=Math.max(gap,Math.min(below+box.height+gap<=panel.height?below:above,panel.height-box.height-gap));
    menu.style.left=left+'px';menu.style.top=top+'px';
  }
  const overviewItemCurrent=item=>isGlobalTab()&&overviewPermitted()&&!overviewLoading&&(overview?.items.includes(item)||overview?.ideas?.includes(item))&&typeof item.revision==='string';
  function showArchivedPrompt(item,session,revision){
    const {trigger,fromOverview}=session;
    const entry=trigger.closest('.entry');
    if(!entry?.isConnected)return;
    archivePrompt?.remove();
    const prompt=element('div','archivePrompt');
    const canComplete=item.kind!=='draft'&&!completed(item);
    const message=element('p','',canComplete
      ?'对应对话已归档。是否确认这条待办此前已完成？'
      :item.kind==='draft'?'对应对话已归档。你可以在这里继续查看这条远期草稿。'
      :'对应对话已归档，这条待办已完成。');
    prompt.setAttribute('role','alertdialog');
    prompt.setAttribute('aria-label','对应对话已归档');
    message.id=token+'-archive-message';
    prompt.setAttribute('aria-describedby',message.id);
    const actions=element('div','detailActions');
    function dismiss(){
      prompt.remove();
      if(archivePrompt===prompt)archivePrompt=null;
      if(trigger.isConnected)trigger.focus({preventScroll:true});
    }
    const confirm=button(canComplete?'确认已完成':'确认','confirmArchived',()=>{
      if(!prompt.isConnected||archivePrompt!==prompt||busy||epoch!==session.epoch)return;
      const stillCurrent=fromOverview?overviewItemCurrent(item):!isGlobalTab()&&permitted()&&data?.revision===session.revision;
      dismiss();
      if(!stillCurrent||!canComplete)return;
      if(fromOverview)void applyOverviewAction(item,{action:'complete'});
      else void action({id:item.id,revision,cardVersion:item.cardVersion,action:'complete'});
    });
    const cancel=button('取消','',dismiss);
    actions.append(confirm,cancel);prompt.append(message,actions);
    prompt.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();dismiss();}
    });
    archivePrompt=prompt;
    trigger.parentElement.after(prompt);
    cancel.focus({preventScroll:true});
  }
  function currentComposer(){
    const layout=findLayout();
    if(layout.error||layout.frame!==frame||layout.parent!==host?.parentElement)return null;
    const selector='[data-codex-composer-root][data-composer-placement="thread"] [data-codex-composer="true"][contenteditable="true"][role="textbox"]';
    const editors=[...frame.querySelectorAll(selector)].filter(node=>visible(node)&&!node.closest('[inert],[aria-disabled="true"]'));
    return editors.length===1?editors[0]:null;
  }
  function cardReference(item,fromOverview){
    const parts=String(item.id).split('/');
    const board=fromOverview?item.board:parts.length===2?parts[0]:projectId;
    const id=parts.at(-1),name=options.projectNames[board],title=String(item.title||'').replace(/\s+/g,' ').trim();
    if(parts.length>2||!Object.hasOwn(options.projectNames,board)||!/^(TASK|DRAFT)-\d+(?:\.\d+)*$/.test(id)||!title)return null;
    return '【待办引用｜'+name.replace(/[｜】]/gu,' ')+'｜'+board+'/'+id+'｜'+title+'】';
  }
  function appendReference(editor,reference,stillCurrent){
    if(!editor||!reference||!stillCurrent())throw Error('当前对话发送框尚未就绪或已经切换。');
    if(!document.queryCommandSupported?.('insertText'))throw Error('当前发送框不支持插入引用。');
    editor.focus({preventScroll:true});
    if(!stillCurrent()||document.activeElement!==editor)throw Error('发送框已变化，请重新选择事项。');
    // Append after the existing draft, even if a range or an inline mention was selected.
    const before=editor.textContent, tail=editor.lastElementChild;
    const range=document.createRange();
    if(tail?.matches('p')&&tail.lastChild?.nodeName==='BR')range.setStartBefore(tail.lastChild);
    else{range.selectNodeContents(tail?.matches('p')?tail:editor);range.collapse(false);}
    range.collapse(true);
    const selection=document.getSelection();
    selection.removeAllRanges();selection.addRange(range);
    if(!stillCurrent()||!selection.isCollapsed||!editor.contains(selection.anchorNode))throw Error('发送框已变化，请重新选择事项。');
    const inserted=document.execCommand('insertText',false,(before&&!/\s$/.test(before)?' ':'')+reference+' ');
    const after=editor.textContent.replace(/\u00a0/g,' ');
    if(!inserted||!after.trimEnd().endsWith(reference)||after.length<=before.length)throw Error('插入结果待核，请先查看发送框。');
  }
  function showItemMenu(item,trigger,point,fromOverview){
    const valid=()=>trigger.isConnected&&!busy&&!collapsed&&(fromOverview?overviewItemCurrent(item):!isGlobalTab()&&permitted()&&data);
    if(!valid())return;
    closeItemMenu();
    const menu=ui.menu,session={trigger,epoch,scroll:ui.list.scrollTop,revision:fromOverview?item.revision:data.revision,fromOverview};openMenu=session;
    const currentMenu=()=>openMenu===session&&session.epoch===epoch&&valid()&&(fromOverview||data.revision===session.revision);
    const destination=item.jumpThreadId;
    const validDestination=typeof destination==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(destination);
    const openChat=button('跳转到对应对话','',async()=>{
      if(jumping||!currentMenu()||!validDestination)return;
      jumping=true;
      const sourceEpoch=epoch,sourceChat=chatId,sourceTab=tab;
      closeItemMenu(true);
      const body={id:item.id,revision:fromOverview?item.revision:item.sourceRevision??data.revision};
      if(fromOverview)body.board=item.board;
      try{
        const verified=await request('jump',body);
        if(disposed||epoch!==sourceEpoch||selectedChat()!==sourceChat||tab!==sourceTab)return;
        if(verified?.threadId!==destination)throw Error('对应对话已变更，请刷新后再跳转。');
        if(typeof verified.archived!=='boolean')throw Error('无法确认对应对话是否归档，请稍后再试。');
        if(verified.archived){
          showArchivedPrompt(item,session,body.revision);
          return;
        }
        if(destination===sourceChat)return;
        // Match the desktop's existing message-to-view route. Do not open a protocol URL or a second instance.
        window.dispatchEvent(new MessageEvent('message',{
          data:{type:'navigate-to-route',path:'/local/'+destination},
          origin:location.origin,source:window
        }));
      }catch(e){
        if(disposed||epoch!==sourceEpoch||tab!==sourceTab)return;
        if(fromOverview){overviewError=e.message;ui.overviewError.textContent=overviewError;ui.overviewError.hidden=false;}
        else error(e.message);
      }finally{jumping=false;}
    });
    openChat.setAttribute('role','menuitem');openChat.tabIndex=-1;
    if(!validDestination){openChat.setAttribute('aria-disabled','true');openChat.title='这条记录没有可定位的对话';}
    if(!options.solo)menu.append(openChat);
    const capturedChat=chatId,capturedComposer=currentComposer(),reference=cardReference(item,fromOverview);
    const cite=button('引用到当前对话','',()=>{
      if(!currentMenu()){if(openMenu===session)closeItemMenu();return;}
      closeItemMenu();
      try{
        appendReference(capturedComposer,reference,()=>session.epoch===epoch&&selectedChat()===capturedChat&&currentComposer()===capturedComposer);
      }catch(e){
        if(fromOverview){overviewError=e.message;ui.overviewError.textContent=e.message;ui.overviewError.hidden=false;}
        else error(e.message);
      }
    });
    cite.setAttribute('role','menuitem');cite.tabIndex=-1;
    cite.title='把原项目、卡号和标题追加到当前发送框';
    if(!options.solo)menu.append(cite);
    const choose=(command,body)=>()=>{
      if(!currentMenu()){if(openMenu===session)closeItemMenu();return;}
      closeItemMenu(true);
      if(command==='edit')void (fromOverview?readOverviewItem(item,true):openDetail(item,true));
      else if(fromOverview)void applyOverviewAction(item,{action:command,...body});
      else void action({id:item.id,revision:item.sourceRevision,cardVersion:item.cardVersion,action:command,...body});
    };
    const add=(text,command,body)=>{const option=button(text,'',choose(command,body));option.setAttribute('role','menuitem');option.tabIndex=-1;option.dataset.operation=command;if(body?.horizon)option.dataset.horizon=body.horizon;menu.append(option);};
    for(const option of menuActions(item)){
      if(option.action==='move'&&(parentOf(item)||item.labels.includes('中期')||item.labels.includes('本期目标')))continue;
      add(option.action==='move'&&option.body.horizon==='远期'?'移到中期':option.label,option.action,option.body);
    }
    if(item.kind==='task'&&!completed(item))add('取消此事项','cancel');
    const divider=element('div','menuDivider');divider.setAttribute('role','separator');menu.append(divider);
    add('编辑事项','edit');
    if(options.projectNames.work&&item.kind==='task'&&!completed(item))add(workMember(item)?'移出工作栏':'加入工作栏','work',{included:!workMember(item)});
    if(options.queueEnabled&&!fromOverview&&destination===chatId&&item.kind==='task'&&['待办','To Do'].includes(item.status)&&!(item.labels||[]).some(v=>[...waitKinds,'待核实'].includes(v))){
      const separator=element('div','menuDivider');separator.setAttribute('role','separator');menu.append(separator);
      const enqueue=button('加入本地执行队列','',async()=>{
        if(!currentMenu())return;
        const ownEpoch=epoch;closeItemMenu(true);
        try{
          const receipt=await request('queue-card',{id:item.id,cardVersion:item.cardVersion});
          if(ownEpoch!==epoch)return;
          if(!receipt?.id)throw Error('排队结果待核，请刷新');
          if((queueScope||queueShownScope)!=='chat')chooseQueueScope('chat');
          selectTab('execution');
        }catch(e){if(ownEpoch===epoch)error(e.message);}
      });
      enqueue.title='只排队，需明确领取，不会自动发消息';
      enqueue.setAttribute('role','menuitem');enqueue.tabIndex=-1;menu.append(enqueue);
    }
    trigger.setAttribute('aria-expanded','true');menu.hidden=false;
    positionItemMenu(menu,trigger,point);menu.querySelector('[role=menuitem]')?.focus({preventScroll:true});
  }
  function onOutsidePointer(event){if(openMenu&&!event.composedPath().includes(ui.menu))closeItemMenu();}
  function onMenuKey(event){
    if(!openMenu)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeItemMenu(true);return;}
    if(event.key==='Tab'){closeItemMenu(true);return;}
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    const buttons=[...ui.menu.querySelectorAll('[role=menuitem]')],current=buttons.indexOf(shadow.activeElement);
    const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(current+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
    buttons[next]?.focus({preventScroll:true});
  }
  let reusableRows=null;
  function fillCardFace(trigger,title,caption,symbol,isDone,inProgress,time){
    const mark=element('span','statusMark',symbol);
    mark.setAttribute('aria-hidden','true');
    const line=element('span','rowMeta'), indicator=element('span','rowStatus');
    indicator.classList.toggle('isDone',isDone);indicator.classList.toggle('inProgress',inProgress);
    indicator.title=caption;indicator.append(mark,document.createTextNode(caption));line.append(indicator);
    if(time&&Number.isFinite(Date.parse(time))){
      const date=new Date(time);
      const options={timeZone:'Asia/Shanghai'};
      const onSameDay=date.toLocaleDateString('zh-CN',options)===new Date().toLocaleDateString('zh-CN',options);
      const formatted=new Intl.DateTimeFormat('zh-CN',onSameDay?{...options,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}:{...options,month:'numeric',day:'numeric'}).format(date);
      const timeNode=element('time','',formatted);timeNode.dateTime=date.toISOString();timeNode.title=date.toLocaleString('zh-CN',options);line.append(timeNode);
    }
    trigger.append(element('span','itemText',title),line);
  }
  function itemRow(item,fromOverview=false,metadata=''){
    const retained=!directionOpen&&reusableRows?.get(item);
    if(retained&&retained.notesMetadata===metadata)return retained;
    const entry=element('section','entry'+(completed(item)?' done':'')),row=element('div','row');entry.dataset.itemId=String(item.id);
    if(fromOverview)entry.dataset.board=item.board;
    const isDone=completed(item),trigger=button(undefined,'title',()=>{closeItemMenu();void (fromOverview?readOverviewItem(item):openDetail(item));});
    const status=item.kind==='draft'?'远期草稿':item.status||'待办';
    const symbol=item.kind==='draft'?'◇':status==='已取消'?'–':isDone?'✓':status==='进行中'?'◔':'○';
    const progress=item.steps?.length?' · '+item.steps.filter(s=>s.done).length+'/'+item.steps.length:'';
    const flags=(item.labels||[]).filter(x=>['重要','待核实','待排期',...waitKinds].includes(x));
    const caption=[status+progress,...flags,...(workMember(item)&&tab!=='work'?['工作',item.work_group||item.workGroup]:[]),metadata].filter(Boolean).join(' · ');
    fillCardFace(trigger,item.title,caption,symbol,isDone,status==='进行中',item.updatedAt||item.updatedDate||item.createdAt||item.createdDate);
    trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');trigger.title='左键查看，右键操作';
    row.append(trigger);entry.append(row);
    const handleContext=event=>{
      if(event.target.closest?.('.detail'))return;
      event.preventDefault();event.stopPropagation();showItemMenu(item,trigger,{x:event.clientX,y:event.clientY},fromOverview);
    };
    entry.addEventListener('contextmenu',handleContext);
    trigger.addEventListener('keydown',event=>{
      if(event.key!=='ContextMenu'&&!(event.shiftKey&&event.key==='F10'))return;
      event.preventDefault();event.stopPropagation();showItemMenu(item,trigger,undefined,fromOverview);
    });
    if(fromOverview){
      if(overviewKey===overviewIdentity(item))entry.append(overviewDetail?detailForm(overviewDetail,true):element('p','meta','正在读取详情…'));
    }
    entry.notesRow=item;entry.notesMetadata=metadata;
    if(!fromOverview&&editing?.id===item.id)entry.append(detailForm(editing));return entry;
  }
  const overviewIdentity=item=>JSON.stringify([item.board,item.id]);
  const isGlobalTab=()=>tab==='overview'||tab==='work';
  const workMember=item=>item.kind==='task'&&((item.board==='work'||item.id.startsWith('work/'))?
    !(item.workHidden||item.work_hidden):item.labels?.includes('工作'));
  let workFilter='all',addingWork=false;
  const workDraft=()=>chatId?'project-notes/input/'+chatId+'/work':null;
  const workOwner=item=>options.targets.find(t=>t.id===item.jumpThreadId);
  function workForm(){
    const form=element('form','detail workForm'),key=workDraft();
    const title=element('input'),group=element('input'),linked=element('input');
    title.placeholder='要做什么？';title.setAttribute('aria-label','工作事项');title.maxLength=200;title.required=true;
    group.placeholder='工作分组，可选';group.setAttribute('aria-label','工作分组');group.maxLength=60;
    linked.type='checkbox';linked.disabled=!permitted();
    const check=element('label','workCheck');check.append(linked,document.createTextNode('关联当前对话'));
    let saved;
    try{saved=JSON.parse(recall(key)||'null');}catch{}
    if(saved){title.value=saved.title;group.value=saved.group;linked.checked=!linked.disabled&&saved.target===chatId;}
    const save=()=>remember(key,JSON.stringify({title:title.value,group:group.value,target:linked.checked?chatId:null}));
    form.addEventListener('input',save);
    const controls=element('div','detailActions'),submit=button('记下工作');
    submit.type='submit';submit.disabled=busy||!overview?.workRevision;
    controls.append(submit,button('取消','',()=>{remember(key,'');addingWork=false;renderOverview();}));
    form.append(title,group,check,controls);
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(!form.isConnected||key!==workDraft()||tab!=='work'||busy||!overviewPermitted()||!title.value.trim())return;
      const stamp=epoch,revision=overview.workRevision;
      save();const text=recall(key);
      submit.disabled=true;lock(true);
      try{
        const result=await request('overview-action',{action:'createWork',board:'work',revision,title:title.value.trim(),
          group:group.value.trim(),...(linked.checked?{targetThread:chatId}:{})});
        if(stamp!==epoch||disposed||!result?.created)return;
        if(recall(key)===text)remember(key,'');
        addingWork=false;loadedEpoch=-1;
      }catch(e){if(stamp===epoch&&!disposed){ui.overviewError.hidden=false;ui.overviewError.textContent=e.message;}}
      finally{
        if(stamp===epoch&&!disposed){
          lock(false);submit.disabled=false;
          if(isGlobalTab()&&!addingWork)void loadOverview();
          else if(!isGlobalTab()&&loadedEpoch===-1)void refresh();
        }
      }
    });
    return form;
  }
  function renderWork(){
    const rows=[],query=ui.workSearch.value.trim().toLowerCase(),all=overviewPermitted()?(overview?.items||[]).filter(workMember):[];
    const loose=i=>!i.jumpThreadId||i.inactiveTarget||i.needsOwner;
    const match=i=>(workFilter==='all'||(workFilter==='mine'?i.jumpThreadId===chatId:loose(i)))&&
      (!query||[i.title,i.workGroup,i.workArea,i.id,i.projectName,workOwner(i)?.title].join(' ').toLowerCase().includes(query));
    const selected=all.filter(match),open=selected.filter(i=>!completed(i)),finished=selected.filter(completed);
    ui.heading.textContent='工作清单';
    ui.workNew.textContent=addingWork?'收起':recall(workDraft())?'续写':'＋ 新建';
    ui.workNew.disabled=busy||!overview?.workRevision||!overviewPermitted();
    for(const btn of ui.workTools.querySelectorAll('[data-work-filter]')){
      const f=btn.dataset.workFilter;
      const n=all.filter(i=>!completed(i)&&(f==='all'||(f==='mine'?i.jumpThreadId===chatId:loose(i)))).length;
      btn.textContent=({all:'全部',mine:'本对话',loose:'待关联'})[f]+' '+n;
      btn.setAttribute('aria-pressed',String(workFilter===f));
    }
    ui.overviewError.textContent=overviewError;ui.overviewError.hidden=!overviewError;
    if(addingWork)rows.push(workForm());
    if(overview?.workSync?.name&&!overview.workSync.message)rows.push(element('p','workSync',overview.workSync.name+' · 自动读取新增和修改'));
    if(overview?.workSync?.message)rows.push(element('p','notes problem',overview.workSync.message));
    const pending=all.filter(i=>i.workReview);
    if(pending.length){
      const review=element('details','workGroup');review.dataset.workReview='yes';
      review.open=!!ui.list.querySelector('[data-work-review][open]')||pending.some(i=>overviewIdentity(i)===overviewKey);
      review.append(element('summary','problem','桌面文本有 '+pending.length+' 条待核对'));
      for(const i of pending){
        const jump=button(i.title,'more',()=>{
          workFilter='all';ui.workSearch.value='';
          if(completed(i))ui.done.open=true;
          void readOverviewItem(i);
        });
        review.append(jump);
      }
      rows.push(review);
    }
    if(overview?.unavailable?.length)rows.push(element('p','notes problem','暂未读到 · '+overview.unavailable.join('、')));
    const caption=item=>{
      const name=workOwner(item)?.title;
      const link=loose(item)?(item.jumpThreadId?'原对话不可用':'待关联'):(name||item.projectName).replace(/^【项目】/,'');
      return item.workReview?'文本待核对 · '+link:link;
    };
    const groups=new Map(),prior=new Map([...ui.list.querySelectorAll('details[data-work-group]')].map(g=>[g.dataset.workGroup,g.open]));
    for(const item of open.sort((a,b)=>(a.workOrder??1e9)-(b.workOrder??1e9)||dateScore(b)-dateScore(a))){
      const group=item.workGroup||(item.board==='work'?'未分组':item.projectName);
      if(!groups.has(group))groups.set(group,[]);
      groups.get(group).push(item);
    }
    let index=0;
    for(const [name,items] of groups){
      index++;
      items.sort((a,b)=>priority(b)-priority(a));
      const group=element('details','workGroup');group.dataset.workGroup=name;
      group.open=query!==''||items.some(i=>overviewIdentity(i)===overviewKey)||(prior.get(name)??true);
      const summary=element('summary');
      summary.append(element('span','workIndex',String(index).padStart(2,'0')),element('strong','',name),element('span','workTotal',items.length));
      group.append(summary);
      for(const item of items){
        const row=itemRow(item,true,caption(item));
        if(items.length===1&&item.title===name){
          const single=element('div','workSingle');
          single.append(element('span','workIndex',String(index).padStart(2,'0')),row);
          rows.push(single);
        }else group.append(row);
      }
      if(group.childElementCount>1)rows.push(group);
    }
    if(!open.length&&!addingWork)rows.push(element('p','empty',overviewLoading?'正在读取工作清单…':!overviewPermitted()?'请先打开一个对话。':!overview?'请刷新工作清单。':query?'没有匹配的工作。':workFilter==='mine'?'本对话暂无未完成的工作。':workFilter==='loose'?'没有待关联的工作。':'暂无未完成工作。'));
    ui.done.hidden=!overview;ui.doneSummary.textContent=closedSummary(finished);
    reconcile(ui.list,rows);reconcile(ui.doneList,finished.map(i=>itemRow(i,true,caption(i))));
    if(!overviewLoading&&overview)restorePosition();lock(busy);
  }

  async function loadOverview(){
    if(!isGlobalTab()||!overviewPermitted()||overviewLoading||busy)return false;
    const ownEpoch=epoch;overviewLoading=true;overviewError='';overviewDetail=null;overviewKey=null;overviewSequence++;renderOverview();
    try{
      const result=await request('overview');
      if(disposed||ownEpoch!==epoch)return false;
      if(!Number.isInteger(result?.projectCount)||!Array.isArray(result.items)||!Array.isArray(result.unavailable))throw new Error('总待办读取失败，请刷新。');
      overview=result;return true;
    }catch(e){if(!disposed&&ownEpoch===epoch)overviewError=e.message;return false;}
    finally{if(!disposed&&ownEpoch===epoch){overviewLoading=false;if(isGlobalTab())renderOverview();}}
  }
  async function readOverviewItem(item,editable=false){
    if(!overviewItemCurrent(item)||busy||addingWork)return;
    const id=overviewIdentity(item),ownEpoch=epoch,sequence=++overviewSequence;
    if(overviewKey===id&&!editable&&!overviewDetail?.editable){overviewKey=null;overviewDetail=null;renderOverview();return;}
    overviewKey=id;overviewDetail=null;overviewError='';renderOverview();
    try{
      const result=await request('overview-detail',{board:item.board,id:item.id});
      if(disposed||ownEpoch!==epoch||sequence!==overviewSequence||!isGlobalTab())return;
      if(result?.board!==item.board||result.id!==item.id)throw new Error('来源事项不一致，请刷新。');
      overviewDetail={...result,source:item,editable};renderOverview();
    }catch(e){if(!disposed&&ownEpoch===epoch&&sequence===overviewSequence&&isGlobalTab()){overviewError=e.message;overviewKey=null;renderOverview();}}
  }
  async function applyOverviewAction(item,change){
    if(!overviewItemCurrent(item)||busy)return;
    closeItemMenu();overviewSequence++;const ownEpoch=epoch;overviewError='';lock(true);
    let saved=false;
    try{
      const result=await request('overview-action',{board:item.board,id:item.id,revision:item.revision,cardVersion:item.cardVersion,...change});
      if(disposed||ownEpoch!==epoch)return;
      if(result?.board!==item.board||result.id!==item.id)throw new Error('保存回执与来源不一致，请刷新核对。');
      saved=true;ui.saveState.textContent='已保存';
    }catch(e){if(!disposed&&ownEpoch===epoch){overviewError=e.message;if(!isGlobalTab())error(e.message);}}
    finally{
      if(!disposed&&ownEpoch===epoch){
        if(!saved){
          lock(false);ui.saveState.textContent='';ui.saveState.hidden=true;
          ui.overviewError.textContent=overviewError;ui.overviewError.hidden=!overviewError;
          return;
        }
        overview=null;overviewKey=null;overviewDetail=null;
        if(projectId){data=null;loadedEpoch=-1;editing=null;}
        lock(false);render();
        if(isGlobalTab()&&saved)void loadOverview();
        else if(!isGlobalTab()&&saved&&loadedEpoch!==epoch)void refresh();
      }
    }
    return saved;
  }
  const priority=item=>item.labels?.includes('重要')?4:({high:3,medium:2,low:1}[String(item.priority||'').toLowerCase()]||0);
  const isQuota=item=>/额度|配额|限额|quota|rate[- ]?limit/i.test([item.title,...item.labels].join(' '));
  const dateScore=item=>Date.parse(item.updatedAt)||0;
  function reconcile(parent,children){
    let cursor=parent.firstChild;
    for(const child of children){
      if(child===cursor)cursor=cursor.nextSibling;
      else parent.insertBefore(child,cursor);
    }
    while(cursor){const next=cursor.nextSibling;cursor.remove();cursor=next;}
  }
  function renderOverview(){
    if(!ui||!isGlobalTab()||disposed)return;
    closeItemMenu();const rows=[],finished=[];
    ui.filters.classList.toggle('isWork',tab==='work');
    if(tab==='work'){renderWork();return;}
    const keyword=ui.search.value.trim().toLowerCase(),sort=ui.order.value;
    const hasChat=overviewPermitted();
    const base=hasChat&&overview?overview.items:[];
    const pool=(showIdeas||orphansOnly)?base.concat(overview?.ideas||[]):base;
    const matching=pool.filter(item=>{
      if(orphansOnly&&!item.needsOwner&&!item.inactiveTarget)return false;
      if(waitingOnly&&(completed(item)||waitKind(item)!=='等待用户'))return false;
      if(waitFilter&&(completed(item)||waitKind(item)!==waitFilter))return false;
      if(quotaOnly&&!isQuota(item))return false;
      return !keyword||[item.title,item.projectName,ownerOf(item)?.title,item.id,item.status,item.nextAction,...item.labels].join(' ').toLowerCase().includes(keyword);
    });
    matching.sort((a,b)=>(sort==='important'?priority(b)-priority(a):0)||dateScore(b)-dateScore(a)||a.projectName.localeCompare(b.projectName,'zh-CN')||a.id.localeCompare(b.id));
    const items=matching.filter(item=>!completed(item)),done=matching.filter(completed);
    ui.heading.textContent='总待办';
    ui.quota.setAttribute('aria-pressed',String(quotaOnly));ui.waiting.setAttribute('aria-pressed',String(waitingOnly));
    ui.ideas.setAttribute('aria-pressed',String(showIdeas));ui.orphans.setAttribute('aria-pressed',String(orphansOnly));
    ui.waitFilter.value=waitFilter;
    ui.summary.textContent=overview?items.length+' 项 · '+(overview.projectCount-overview.unavailable.length)+'/'+overview.projectCount+' 个清单'+(overview.unavailable.length?' · 未读：'+overview.unavailable.join('、'):''):'';
    ui.overviewError.textContent=overviewError;ui.overviewError.hidden=!overviewError;
    if(overview?.targetsKnown===false&&orphansOnly)rows.push(element('p','notes problem','暂时无法核对聊天归属，请稍后刷新。'));
    if(!hasChat||!items.length){
      const note=!hasChat?'请先打开一个对话。':overviewLoading?'正在汇总待办…':overviewError?'可点刷新重新读取。':overview?.unavailable.length?'已读清单中没有符合条件的待办。':keyword||quotaOnly||waitingOnly||orphansOnly||waitFilter?'没有符合条件的待办。':'没有未完成的待办。';
      rows.push(element('p','empty',note));
    }
    if(overview?.today?.length&&!waitingOnly&&!waitFilter&&!quotaOnly&&!orphansOnly&&!keyword)rows.unshift(todayList(overview.today));
    function overviewRow(item){
      const nativePriority=priority(item);
      const meta=[...(item.needsOwner?['待归属']:item.inactiveTarget?['原对话不可用']:[]),ownerOf(item)?.title||item.projectName,...(item.kind==='draft'?[]:[category(item)]),...(nativePriority?[['','低优先','中优先','高优先','重要'][nativePriority]]:[]),...(isQuota(item)?['额度']:[])];
      const row=itemRow(item,true,meta.join(' · '));
      if((waitingOnly||waitFilter)&&!row.querySelector('.meta')){
        row.querySelector('.row').after(element('p','meta next',item.nextAction||'待明确下一步 · 右键编辑'));
      }
      return row;
    }
    const page=items.slice(0,overviewLimit);
    if(waitingOnly){
      const deferred=item=>/下次|仅在|条件.*变化|等待重新|方便时/.test(item.nextAction||'');
      for(const [label,filtered] of [['需要确认或提供',page.filter(i=>!deferred(i))],['等条件满足',page.filter(deferred)]]){
        if(!filtered.length)continue;
        rows.push(element('div','waitHeading',label+' · '+filtered.length));
        for(const item of filtered)rows.push(overviewRow(item));
      }
    }else for(const item of page)rows.push(overviewRow(item));
    if(items.length>overviewLimit)rows.push(button('显示更多','more',()=>{overviewLimit+=50;renderOverview();}));
    ui.done.hidden=!overview;ui.doneSummary.textContent=closedSummary(done);
    for(const item of done)finished.push(overviewRow(item));
    reconcile(ui.list,rows);reconcile(ui.doneList,finished);
    if(!overviewLoading&&overview)restorePosition();
    lock(busy);
  }
  function render(){
    if(!ui||disposed)return;
    closeItemMenu();
    const rows=[],finished=[];
    directionHeader();
    const items=permitted()&&data?data.items:[],active=items.filter(item=>!completed(item)&&
      !(data.roadmap&&!data.roadmap.unavailable&&structural(item)&&group(item)==='near'));
    const counts={near:0,far:0,ideas:0};for(const item of active)counts[group(item)]++;
    for(const [name,node]of Object.entries(ui.tabs)){node.textContent=tabLabels[name]+(Object.hasOwn(counts,name)?' '+counts[name]:'');node.setAttribute('aria-pressed',String(tab===name));}
    const isOverview=isGlobalTab(),isExecution=tab==='execution';
    ui.executionPane.hidden=!isExecution;ui.list.hidden=isExecution;
    ui.workPlan.hidden=tab!=='near'&&!isExecution;
    if(tab!=='near')ui.activity.hidden=true;
    ui.filters.hidden=!isOverview;ui.add.hidden=isOverview||isExecution;ui.done.hidden=isOverview||isExecution;
    ui.saveState.hidden=isExecution||!ui.saveState.textContent;ui.error.hidden=isOverview||isExecution||!ui.error.textContent;
    if(isExecution){
      ui.heading.textContent='执行';
      if(!chatId)drawQueue([],'请先打开一个对话。');
      lock(busy);ui.saveState.hidden=true;return;
    }
    if(isOverview){renderOverview();return;}
    const name=permitted()?(Object.hasOwn(options.projectNames,projectId)?options.projectNames[projectId]:data?.project?.name):null;
    ui.heading.textContent=name?String(name)+' · 待办':'项目待办';
    if(directionOpen&&tab==='near'&&data?.roadmap&&permitted()){
      ui.workPlan.hidden=ui.activity.hidden=ui.add.hidden=ui.done.hidden=true;
      ui.heading.textContent=name||'项目方向';
      renderDirection();lock(busy);return;
    }
    const selected=active.filter(item=>group(item)===tab);
    if(data?.captureWarning)rows.push(element('p','notes problem',data.captureWarning));
    if(!permitted())rows.push(element('p','empty','当前项目尚未接入待办。'));
    else if(!data)rows.push(element('p','empty','正在读取本地记录…'));
    else if(!selected.length)rows.push(element('p',tab==='near'?'empty onlyNear':'empty',tab==='ideas'?'远期计划先存为草稿，可右键转为近期待办。':'这栏暂时没有待办。'));
    else{
      const shared=selected.filter(item=>data.sharedBoard&&!item.labels?.some(label=>label.startsWith('thread-owner-')));
      const personal=selected.filter(item=>!shared.includes(item));
      for(const item of personal){
        const parent=parentOf(item),stage=parent&&item.directionOwner&&ownCards().find(c=>c.id===parent);
        rows.push(itemRow(item,false,stage?stage.title:parent?'上级待核':''));
      }
      if(shared.length){
        const fold=element('details','shared');
        fold.open=shared.some(item=>item.id===editing?.id)||(ui.list.querySelector('.shared')?.open??savedView(chatId).shared??!personal.length);
        fold.append(element('summary','','项目共享 '+shared.length));
        for(const item of shared)fold.append(itemRow(item,false,options.targets.find(t=>t.id===item.jumpThreadId)?.title||''));
        rows.push(fold);
      }
    }
    const done=items.filter(completed);ui.doneSummary.textContent=closedSummary(done);for(const item of done)finished.push(itemRow(item));
    ui.newTitle.placeholder=tab==='ideas'?'记下远期计划…':tab==='far'?'记下中期事项…':'记下一件事…';
    reconcile(ui.list,rows);reconcile(ui.doneList,finished);
    if(data)restorePosition();
    lock(busy);
  }
  function selectTab(name){
    if(directionOpen){directionOpen=false;newDirection=null;editing=null;detailSequence++;if(tab===name){render();ui.list.scrollTop=directionScroll;return;}}
    if(tab===name)return;
    addingWork=false;
    closeReader(false);
    planSignature=null;ui.workPlan.replaceChildren();
    saveView();remember(inputKey(),ui.newTitle.value);tab=name;restoringScroll=options.preferNear;restoreInput();editing=null;detailSequence++;
    overviewKey=null;overviewDetail=null;overviewSequence++;
    queueRequestKey=null;queueSequence++;render();
    if(name==='near'&&options.preferNear)void syncQueue(true);
    if(name==='execution')void syncQueue(true);
    else if(isGlobalTab())void loadOverview();
    else if(threadId&&projectId&&loadedEpoch!==epoch)void refresh();
  }
  function buildHost(){
    if(host)return;
    host=element('aside');host.id='project-notes-independent-column-v1';host.dataset.projectNotesOwner=token;host.setAttribute('aria-label','独立项目待办栏');
    shadow=host.attachShadow({mode:'open'});const sheet=element('style');sheet.textContent=css;shadow.append(sheet);
    shell=element('div','shell');const header=element('header'),heading=element('strong','','项目待办');header.append(heading,button('↻','icon',()=>refresh(),'刷新待办'),button('−','icon',()=>{userCollapsed=true;schedule();},'收起待办栏'));
    const nav=element('nav');nav.setAttribute('aria-label','事项分类');const tabs={};
    const categories=['near','far','ideas'];
    if(options.queueEnabled)categories.unshift('execution');
    if(options.projectNames.work){categories.push('work');shell.classList.add('hasWork');}
    categories.push('overview');
    for(const name of categories){
      const label=tabLabels[name];
      tabs[name]=button(label,name==='overview'?'overviewTab':name==='execution'?'executionTab':name==='work'?'workTab':'',()=>selectTab(name));
      nav.append(tabs[name]);
    }
    const filters=element('div','overviewFilters'),search=element('input');
    search.type='search';search.placeholder='搜索标题或项目';search.setAttribute('aria-label','搜索总待办');
    search.addEventListener('input',()=>{overviewLimit=50;renderOverview();});
    const filterRow=element('div','filterRow'),order=element('select');order.setAttribute('aria-label','排序');
    for(const [value,label]of [['important','按重要程度'],['recent','按最近更新']]){const option=element('option','',label);option.value=value;order.append(option);}
    order.addEventListener('change',()=>{overviewLimit=50;renderOverview();});
    const quota=button('额度相关','',()=>{quotaOnly=!quotaOnly;overviewLimit=50;renderOverview();});
    const summary=element('p','overviewSummary');summary.setAttribute('aria-live','polite');
    const overviewErrorNode=element('p','overviewError');overviewErrorNode.setAttribute('role','alert');overviewErrorNode.hidden=true;
    const waiting=button('等我处理','',()=>{waitingOnly=!waitingOnly;waitFilter='';overviewLimit=50;renderOverview();});
    const more=element('div','moreFilters');
    const ideas=button('含远期草稿','',()=>{showIdeas=!showIdeas;orphansOnly=false;overviewLimit=50;renderOverview();});
    const orphans=button('待归属','',()=>{orphansOnly=!orphansOnly;overviewLimit=50;renderOverview();});
    const waitFilterSelect=element('select');waitFilterSelect.setAttribute('aria-label','按等待原因筛选');
    for(const kind of ['',...waitKinds]){
      const option=element('option','',kind||'全部状态');option.value=kind;waitFilterSelect.append(option);
    }
    waitFilterSelect.addEventListener('change',()=>{waitFilter=waitFilterSelect.value;waitingOnly=false;overviewLimit=50;renderOverview();});
    more.append(ideas,orphans,waitFilterSelect);
    filterRow.append(order,quota,waiting);filters.append(search,filterRow,more,summary,overviewErrorNode);filters.hidden=true;
    const workTools=element('div','workTools'),workLine=element('div','workSearchLine'),workSearch=element('input');
    workSearch.type='search';workSearch.placeholder='搜索工作或项目';workSearch.setAttribute('aria-label','搜索工作');
    workSearch.addEventListener('input',()=>renderOverview());
    const workNew=button('＋ 新建','',()=>{
      if(busy||tab!=='work')return;
      addingWork=!addingWork;overviewKey=null;overviewDetail=null;overviewSequence++;renderOverview();
      if(addingWork)ui.list.scrollTop=0;
    });
    workLine.append(workSearch,workNew);
    const scopes=element('div','filterRow');
    for(const f of ['all','mine','loose']){
      const opt=button('','',()=>{workFilter=f;overviewKey=null;overviewDetail=null;overviewSequence++;renderOverview();});
      opt.dataset.workFilter=f;scopes.append(opt);
    }
    workTools.append(workLine,scopes);filters.append(workTools);
    const errorNode=element('p','error');errorNode.setAttribute('role','alert');errorNode.hidden=true;
    const list=element('div','list');list.setAttribute('aria-live','polite');
    const add=element('form','add'),newTitle=element('input');newTitle.maxLength=200;newTitle.setAttribute('aria-label','新事项');newTitle.autocomplete='off';
    const addIcon=element('span','addIcon','＋');addIcon.setAttribute('aria-hidden','true');
    const addButton=button('记下');addButton.type='submit';addButton.dataset.operation='create';add.append(addIcon,newTitle,addButton);
    newTitle.addEventListener('input',()=>remember(inputKey(),newTitle.value));
    add.addEventListener('submit',async event=>{
      event.preventDefault();
      const key=inputKey(),raw=newTitle.value,title=raw.trim();
      if(!key||!title||!permitted())return;
      remember(key,raw);
      const success=await action({action:'create',kind:tab==='ideas'?'draft':'task',title,horizon:tab==='far'?'远期':'近期'});
      if(success&&recall(key)===raw){
        remember(key,'');
        if(!disposed&&inputKey()===key)newTitle.value='';
      }
    });
    const done=element('details','completed'),doneSummary=element('summary','','已完成 0'),doneList=element('div');done.append(doneSummary,doneList);
    const menu=element('div','itemMenu');menu.hidden=true;menu.setAttribute('role','menu');menu.setAttribute('aria-label','事项操作');menu.addEventListener('keydown',onMenuKey);
    list.addEventListener('scroll',()=>{if(openMenu&&(!directionOpen||openMenu.scroll!==list.scrollTop))closeItemMenu();},{passive:true});done.addEventListener('scroll',()=>closeItemMenu(),{passive:true});
    const executionPane=element('section','executionPane');executionPane.setAttribute('aria-label','当前执行事项');
    const queueScopes=element('div','queueScopes');queueScopes.setAttribute('role','group');queueScopes.setAttribute('aria-label','执行范围');queueScopes.hidden=true;
    const executionContent=element('div');
    executionPane.append(queueScopes,executionContent);
    executionPane.hidden=true;
    const saveState=element('footer','','');saveState.hidden=true;
    const activity=button('','activity',()=>selectTab('execution'));activity.hidden=true;
    const workPlan=element('section','workPlan');workPlan.setAttribute('aria-label','本轮安排和分工');
    const direction=button('','direction',()=>openDirection(!directionOpen),'项目方向与阶段');direction.hidden=true;
    shell.append(header,nav,filters,direction,workPlan,activity,errorNode,...(options.queueEnabled?[executionPane]:[]),list,add,done,saveState,menu);shadow.append(shell);
    const rail=element('div','rail'),expand=button('待办','',()=>{userCollapsed=false;schedule();},'展开独立待办栏');rail.append(expand);rail.hidden=true;shadow.append(rail);
    ui={heading,tabs,workSearch,workNew,workTools,direction,activity,workPlan,ideas,orphans,waitFilter:waitFilterSelect,error:errorNode,list,newTitle,addButton,add,done,doneSummary,doneList,saveState,rail,expand,menu,filters,search,order,quota,waiting,summary,overviewError:overviewErrorNode,executionPane,queueScopes,executionContent};
  }
  function restoreFrameMarks(){for(const [node,value]of frameMarks){if(node.getAttribute(frameAttribute)===token){if(value===null)node.removeAttribute(frameAttribute);else node.setAttribute(frameAttribute,value);}}frameMarks.clear();}
  function detach(){
    closeReader(false);closeItemMenu();
    if(workspace){epoch++;clearRequests('布局已变化，请刷新核对，勿重复提交。');data=null;editing=null;busy=false;loadedEpoch=-1;overviewLoading=false;overview=null;}
    restoreFrameMarks();host?.remove();style?.remove();style=null;workspace=null;nativeAside=null;frame=null;resizeObserver?.disconnect();observedWorkspace=null;observedAside=null;width=0;
  }
  let layoutChecks=0,popupHolds=0,popupHeld=false,refreshOnResume=false;
  const layoutHistory=[];
  function recordLayout(){
    const state=host?.isConnected?(collapsed?(userCollapsed?'user-collapsed':'narrow'):'visible'):status;
    if(layoutHistory.at(-1)?.state===state)return;
    layoutHistory.push({at:new Date().toISOString(),state});
    if(layoutHistory.length>10)layoutHistory.shift();
  }
  function synchronize(){
    if(disposed)return;
    layoutChecks++;
    if(coveredByPopup()){
      if(!popupHeld)popupHolds++;
      popupHeld=true;return;
    }
    popupHeld=false;
    const layout=findLayout();
    if(layout.error){status=layout.error;detach();recordLayout();return;}
    buildHost();
    if(workspace!==layout.parent||frame!==layout.frame){restoreFrameMarks();workspace=layout.parent;frame=layout.frame;frameMarks.set(frame,frame.getAttribute(frameAttribute));frame.setAttribute(frameAttribute,token);}
    nativeAside=layout.right;
    if(!style){style=element('style');style.dataset.projectNotesOwner=token;style.textContent='['+frameAttribute+'="'+token+'"]{max-width:100% !important}';(document.head||document.documentElement).append(style);}
    const remounted=!host.isConnected;
    if(nativeAside){
      const anchor=layout.rightSlot||nativeAside;
      if(host.parentElement!==workspace||host.nextElementSibling!==anchor)workspace.insertBefore(host,anchor);
    }
    else if(host.parentElement!==workspace||workspace.lastElementChild!==host)workspace.append(host);
    if(remounted){epoch++;loadedEpoch=-1;data=null;editing=null;busy=false;}
    const available=workspace.getBoundingClientRect().width-(nativeAside?.getBoundingClientRect().width||0);
    const desired=options.solo?Math.max(180,Math.floor(available)):Math.floor(Math.min(300,available-320));collapsed=userCollapsed||desired<180;const nextWidth=collapsed?40:desired;
    if(width!==nextWidth){closeItemMenu();width=nextWidth;shell.classList.toggle('compact',width<215);host.style.cssText='box-sizing:border-box;display:block;height:100%;min-height:0;overflow:hidden;flex:0 0 '+width+'px;width:'+width+'px;min-width:'+width+'px;max-width:'+width+'px;';}
    shell.hidden=collapsed;ui.rail.hidden=!collapsed;ui.expand.title=desired<180?'窗口较窄，加宽后可展开；原生右侧栏保持不变。':'展开独立待办栏';
    const selected=selectedChat(),selectedProject=threadProject(selected),chatChanged=selected!==chatId;
    const routeChanged=selectedProject!==projectId;
    if(chatChanged||routeChanged){
      closeReader(false);
      saveView();remember(inputKey(),ui.newTitle.value);
      queueScope=null;queueShownScope='chat';queueOptions=[];ui.activity.hidden=true;
      planSignature=null;ui.workPlan.replaceChildren();
      restoreView(selected,selectedProject);
      epoch++;clearRequests('对话或项目已切换，请刷新核对，勿重复提交。');chatId=selected;threadId=allowed.has(selected)?selected:null;projectId=selectedProject;loadedEpoch=-1;data=null;editing=null;busy=false;detailSequence++;overviewLoading=false;overview=null;overviewError='';overviewKey=null;overviewDetail=null;overviewSequence++;restoreInput();ui.saveState.textContent='';ui.saveState.hidden=true;error('');render();}
    else if(remounted)render();
    for(const item of [...pending.values()])item.resume?.();
    if(options.queueEnabled&&(chatChanged||routeChanged||remounted)){
      queueViewKey=null;queueRequestKey=null;queueSequence++;
      drawQueue([],chatId?'正在读取执行事项…':'请先打开一个对话。');void syncQueue(true,true);
    }
    status=threadId&&projectId?'mounted':'unbound-thread';
    if(isGlobalTab()){if((chatChanged||routeChanged||remounted)&&chatId)void loadOverview();}
    else if(threadId&&projectId&&loadedEpoch!==epoch){loadedEpoch=epoch;void loadBoard();}
    if(refreshOnResume){
      refreshOnResume=false;
      if(!chatChanged&&!remounted)void syncQueue(true);
      void syncChanges();
    }
    recordLayout();
    if(resizeObserver&&(observedWorkspace!==workspace||observedAside!==nativeAside)){resizeObserver.disconnect();resizeObserver.observe(workspace);if(nativeAside)resizeObserver.observe(nativeAside);observedWorkspace=workspace;observedAside=nativeAside;}
  }
  function schedule(){if(disposed||scheduled!==null)return;scheduled=setTimeout(()=>{scheduled=null;synchronize();},20);}
  let leaseTimer;
  const changedCards=new Map();
  let syncPending=false,refreshAfterEditing=false,changeBatches=0,externalReads=0;
  function editOpen(){
    return !!(addingWork||newDirection||editing?.editable||overviewDetail?.editable||shadow?.querySelector('.planSteps details[open],.threadPicker[open]'));
  }
  function mergeRows(oldRows,newRows,key){
    const previous=new Map(oldRows.map(row=>[key(row),row]));
    return newRows.map(row=>{
      const old=previous.get(key(row));
      return old?.cardVersion&&old.cardVersion===row.cardVersion?Object.assign(old,row):row;
    });
  }
  async function syncChanges(){
    if((!changedCards.size&&!refreshAfterEditing)||syncPending||disposed||!ui||collapsed||document.hidden||busy||pending.size||jumping||openMenu||archivePrompt?.isConnected)return;
    const global=isGlobalTab();
    if(global?!overviewPermitted()||overviewLoading:!permitted())return;
    if(editOpen()){
      if(!changedCards.size)return;
      const edit=global?overviewDetail:editing;
      const [board,id]=!edit?[]:global?[edit.source.board,edit.source.id]:edit.id.includes('/')?edit.id.split('/'):[projectId,edit.id];
      const touched=edit&&(changedCards.has(board+'/'+id)||changedCards.has(board+'/null'));
      changedCards.clear();refreshAfterEditing=true;
      if(touched){
        syncPending=true;
        try{
          const latest=global?await request('overview-detail',{board,id}):await request('detail',{id:edit.id});
          if((global?overviewDetail:editing)===edit&&latest.cardVersion!==edit.cardVersion){
            const message='这条事项有更新。输入已保留，请核对后保存。';
            if(global){ui.overviewError.textContent=message;ui.overviewError.hidden=false;}else error(message);
          }
        }catch(e){if((global?overviewDetail:editing)===edit)error(e.message);}
        finally{syncPending=false;}
      }
      return;
    }
    refreshAfterEditing=false;
    const batch=[...changedCards.values()];changedCards.clear();
    const ownEpoch=epoch,ownTab=tab,sequence=detailSequence,globalSequence=overviewSequence;
    syncPending=true;
    try{
      const next=await request(global?'overview':'state');
      if(disposed||ownEpoch!==epoch||ownTab!==tab)return;
      if(editOpen()||busy||openMenu||pending.size||detailSequence!==sequence||overviewSequence!==globalSequence){
        for(const e of batch)changedCards.set(e.board+'/'+e.id,e);
        return;
      }
      externalReads++;
      if(global){
        if(!Array.isArray(next?.items))return;
        loadedEpoch=-1;
        next.items=mergeRows(overview?.items||[],next.items,overviewIdentity);
        next.ideas=mergeRows(overview?.ideas||[],next.ideas||[],overviewIdentity);
        if(overviewDetail&&[...next.items,...next.ideas].find(row=>overviewIdentity(row)===overviewKey)!==overviewDetail.source){overviewKey=null;overviewDetail=null;}
        overview=next;renderFresh(true);
      }else{
        next.items=mergeRows(data?.items||[],next.items,row=>row.id);
        if(editing&&next.items.find(row=>row.id===editing.id)?.cardVersion!==editing.cardVersion)editing=null;
        acceptState(next);renderFresh(false);
      }
    }catch(e){if(ownEpoch===epoch){for(const event of batch)changedCards.set(event.board+'/'+event.id,event);error(e.message);}}
    finally{syncPending=false;}
  }
  function renderFresh(global){
    // Keep unchanged row nodes and their click handlers bound to the updated row objects.
    const position=ui.list.scrollTop;
    reusableRows=new Map([...shadow.querySelectorAll('.entry')].filter(n=>!n.querySelector('.detail,.archivePrompt')).map(n=>[n.notesRow,n]));
    try{if(global)renderOverview();else render();}finally{reusableRows=null;}
    ui.list.scrollTop=position;
  }
  function renew(batch=[],revision=null,catalog=null){
    if(disposed)return false;
    if(catalog){
      const previous=options.projectNames[projectId];
      options.targets=catalog.targets;options.projectNames=catalog.projectNames;options.threadProjects=catalog.threadProjects;
      allowed.clear();for(const id of catalog.allowedThreadIds)allowed.add(id);
      if(threadProject(chatId)!==projectId)schedule();
      else if(projectId&&previous!==options.projectNames[projectId]&&!['overview','execution','work'].includes(tab))
        ui.heading.textContent=options.projectNames[projectId]+(directionOpen?'':' · 待办');
      if(isGlobalTab())changedCards.set('route-list',{board:null,id:null});
    }
    if(batch.length)changeBatches++;
    for(const event of batch)changedCards.set(event.board+'/'+event.id,event);
    if(options.leaseMs){clearTimeout(leaseTimer);leaseTimer=setTimeout(cleanup,options.leaseMs);}
    if(options.queueEnabled&&Number.isSafeInteger(revision))queueVersion=revision;
    if(coveredByPopup()){refreshOnResume=true;return true;}
    if(!document.hidden&&(!host?.isConnected||host.closest('[data-app-shell-active-page="false"]')||selectedChat()!==chatId))schedule();
    if(options.queueEnabled){
      void syncQueue(true); // Native turn progress may change without a board or queue write.
    }
    if(tab==='overview'&&ui?.list.querySelector('.todayLog[open]')&&!document.hidden&&!editOpen()&&!busy&&!openMenu&&!pending.size&&!overviewLoading){
      const prior=epoch;
      void request('overview').then(next=>{
        if(prior!==epoch||disposed||!isGlobalTab()||!overview||editOpen()||openMenu||busy||overviewLoading)return;
        if(Array.isArray(next.today)&&JSON.stringify(overview.today)!==JSON.stringify(next.today)){
          overview.today=next.today;renderFresh(true);
        }
      }).catch(()=>{});
    }
    void syncChanges();
    return true;
  }
  function cleanup(){
    if(disposed)return;
    closeReader(false);saveView();window.removeEventListener('pagehide',saveView);clearTimeout(leaseTimer);closeItemMenu();disposed=true;status='disposed';observer?.disconnect();resizeObserver?.disconnect();window.removeEventListener('resize',schedule);document.removeEventListener('visibilitychange',onVisible);document.removeEventListener('pointerdown',onOutsidePointer,true);
    if(scheduled!==null)clearTimeout(scheduled);scheduled=null;clearRequests('待办栏已关闭；在途保存请核对回执，勿重复提交。');restoreFrameMarks();host?.remove();style?.remove();style=null;
    if(globalThis.__projectNotesReceiveV1===receive){if(oldReceive===undefined)delete globalThis.__projectNotesReceiveV1;else globalThis.__projectNotesReceiveV1=oldReceive;}
    if(globalThis[key]===api)delete globalThis[key];
  }
  function onVisible(){if(document.hidden)saveView();else schedule();if(!document.hidden&&!coveredByPopup()&&(['execution','overview','work'].includes(tab)?overviewPermitted():permitted())&&!busy&&!editOpen())void refresh();}
  function refreshSchedule(){
    if(disposed||document.hidden||collapsed||busy||!options.queueEnabled)return;
    if(coveredByPopup()){refreshOnResume=true;return;}
    void syncQueue(true);
  }
  const api={fingerprint,cleanup,refresh,renew,refreshSchedule,inspect:()=>({disposed,status,tab,busy,reading:!!reading,readingReady:!!reading?.loaded,editing:editOpen(),visible:!document.hidden&&!!host?.isConnected&&!collapsed&&host.getBoundingClientRect().width>=180,layoutHistory:[...layoutHistory],layoutChecks,popupHeld,popupHolds,changeBatches,externalReads,mounted:Boolean(host?.isConnected),width,collapsed,threadId,project:projectId,queueReady:Boolean(options.queueEnabled&&ui?.executionPane?.isConnected),queueCount,queueThread:chatId,scheduleRows:ui?.workPlan?.querySelectorAll('.stepLine')?.length||0,queueVisible:Boolean(options.queueEnabled&&ui?.executionPane&&!ui.executionPane.hidden&&!collapsed),queueLabel:ui?.tabs?.execution?.textContent||'',executionGroups:ui?.executionPane?[...ui.executionPane.querySelectorAll('.executionGroup')].map(node=>({status:node.getAttribute('aria-label'),count:node.querySelectorAll('.executionRow').length})):[],itemCount:data?.items?.length??null,footerText:ui?.saveState?.textContent||'',footerHidden:ui?.saveState?.hidden??true,itemMenuReady:Boolean(ui?.menu),itemMenuOpen:Boolean(openMenu),overviewTabReady:Boolean(ui?.tabs?.overview),pendingRequests:pending.size,requestCount})};
  globalThis[key]=api;globalThis.__projectNotesReceiveV1=receive;
  window.addEventListener('pagehide',saveView);
  const selectedAttr='data-app-action-sidebar-thread-selected';
  const identityAttr='data-app-action-sidebar-thread-id';
  const structure='[class*="WorkspaceContent-"],[class*="MainContentViewport-"],[class*="MainContentFrame-"],[data-app-shell-workspace-layout],[data-app-shell-active-page]';
  const composerId='data-above-composer-conversation-id';
  const pageLayoutAttrs=['data-app-shell-active-page','data-app-shell-main-surface','data-app-shell-workspace-layout','data-app-shell-right-panel-full-width'];
  const selectedSelector='['+identityAttr+']['+selectedAttr+'="true"]';
  function affectsLayout(record){
    const target=record.target;
    if(owned(target)||target.nodeType!==1)return false;
    if(pageLayoutAttrs.includes(record.attributeName)||record.attributeName===composerId)return true;
    if(record.attributeName===identityAttr||record.attributeName===selectedAttr){
      return record.attributeName===selectedAttr||target.matches(selectedSelector);
    }
    if(frame?.contains(target)){
      if(record.type==='attributes')return target===frame||target.hasAttribute('data-codex-composer-root');
      return [...record.addedNodes,...record.removedNodes].some(n=>n.nodeType===1&&
        (n.hasAttribute(composerId)||n.matches('[data-codex-composer-root]')||n.querySelector('['+composerId+']')));
    }
    if(record.type==='attributes'){
      if(target.contains(workspace)||target===nativeAside||target.matches(structure))return true;
      return target.matches(selectedSelector)||!!target.querySelector(selectedSelector);
    }
    if(target===workspace||target===nativeAside||target.matches(structure))return true;
    return [...record.addedNodes,...record.removedNodes].some(node=>
      node.nodeType===1&&!owned(node)&&(node.matches(structure+','+selectedSelector)||node.querySelector(structure+','+selectedSelector)));
  }
  observer=new MutationObserver(records=>{
    if(records.some(affectsLayout))schedule();
  });
  observer.observe(document.body||document.documentElement,{subtree:true,childList:true,attributes:true,
    attributeFilter:['class','style','hidden','aria-hidden','inert','data-app-action-sidebar-thread-host-id',composerId,identityAttr,selectedAttr,...pageLayoutAttrs]});
  if(typeof ResizeObserver==='function')resizeObserver=new ResizeObserver(schedule);
  window.addEventListener('resize',schedule,{passive:true});document.addEventListener('visibilitychange',onVisible);document.addEventListener('pointerdown',onOutsidePointer,true);
  synchronize();
  renew();
  return api.inspect();
}
