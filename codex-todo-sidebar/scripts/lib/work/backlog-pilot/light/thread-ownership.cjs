'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const yaml = require('./vendor/js-yaml/js-yaml.js');
const {binding,native}=require('../../../scripts/profile.cjs');
const prefix = 'thread-owner-';
const threadIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const names = new Map();
const targets = Object.entries(binding.threadProjects)
  .filter(([id]) => binding.allowedThreadIds.includes(id) && threadIdPattern.test(id))
  .map(([id,board]) => ({id,board,title:binding.threadNames?.[id] || names.get(id) || id}));
const target = id => targets.find(t => t.id === id);

// The binding list records historical identities. Resolve availability again at write time.
function availableTargets(choices=targets) {
  if(!native)return choices;
  const {DatabaseSync} = require('node:sqlite');
  const home = process.env.CODEX_HOME || path.join(require('node:os').homedir(), '.codex');
  let db;
  try {
    db = new DatabaseSync(path.join(home, 'state_5.sqlite'), {readOnly:true, timeout:350});
    const read = db.prepare('SELECT id FROM threads WHERE archived=0 AND id IN (' +
      choices.map(() => '?').join(',') + ')');
    const active = new Set(read.all(...choices.map(t => t.id)).map(row => row.id));
    return choices.filter(t => active.has(t.id));
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
const owner = item => (item.labels || []).find(label => label.startsWith(prefix))?.slice(prefix.length);
function itemFiles(board,kind) {
  const dir = path.join(board.board,'backlog',kind);
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.md')).map(f => path.join(dir,f)) : [];
}
const frontmatter=/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/;
const promotionMarker=/^<!-- project-notes-promoted: (DRAFT-\d+(?:\.\d+)*) -->\s*$/m;
const sectionTitles={DESCRIPTION:'Description',PLAN:'Implementation Plan',NOTES:'Implementation Notes'};
const fail=(message,status=409)=>Object.assign(new Error(message),{status});

function parseCard(raw,kind,boardId=''){
  const header=frontmatter.exec(raw);
  if(!header)throw fail('事项缺少文件头。',503);
  const doc=yaml.load(header[2],{schema:yaml.JSON_SCHEMA});
  if(typeof doc?.id!=='string'||typeof doc.title!=='string'||!Array.isArray(doc.labels||[]))throw fail('事项文件格式无效。',503);
  const body=raw.slice(header[0].length);
  return {...doc,kind,cardVersion:createHash('sha256').update(boardId).update('\0').update(raw).digest('hex'),labels:doc.labels||[],createdAt:doc.created_date,updatedAt:doc.updated_date,dueDate:doc.due_date,
    description:section(body,'DESCRIPTION')?.text||'',implementationPlan:section(body,'PLAN')?.text,
    implementationNotes:section(body,'NOTES')?.text};
}
function readItems(board,kind){
  const location=path.join(board.board,'backlog');
  if(!fs.existsSync(path.join(location,'config.yml')))throw fail('清单目录不可用。',503);
  const tasks=itemFiles(board,'tasks');
  const promoted=kind==='draft'?new Set(tasks.map(file=>promotionMarker.exec(fs.readFileSync(file,'utf8'))?.[1]).filter(Boolean)):null;
  const files=kind==='task'?tasks:itemFiles(board,'drafts');
  return files.map(file=>parseCard(fs.readFileSync(file,'utf8'),kind,board.id))
    .filter(item=>!item.archived&&!promoted?.has(item.id));
}
function section(body,key){
  const marker=new RegExp('^<!-- SECTION:'+key+':BEGIN -->[ \\t]*\\r?\\n([\\s\\S]*?)^<!-- SECTION:'+key+':END -->[ \\t]*(?=\\r?$)','gm');
  const matches=[...body.matchAll(marker)];
  if(matches.length===1)return {start:matches[0].index,length:matches[0][0].length,text:matches[0][1].trim(),marked:true};
  const legacy=new RegExp('^## '+sectionTitles[key]+'(?: \\(Optional\\))?[ \\t]*\\r?\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))','gm');
  const headings=[...body.matchAll(legacy)];
  if(headings.length===1)return {start:headings[0].index,length:headings[0][0].length,text:headings[0][1].trim(),marked:false};
  return null;
}
function replaceSection(body,key,content,nl){
  const current=section(body,key);
  const begin='<!-- SECTION:'+key+':BEGIN -->',end='<!-- SECTION:'+key+':END -->';
  if(content.includes(begin)||content.includes(end)||promotionMarker.test(content))throw fail('说明含保留的 Markdown 标记。',400);
  const block=[begin,content.replace(/\r?\n/g,nl),end].join(nl);
  if(current?.marked){
    if(body.indexOf(begin)!==body.lastIndexOf(begin)||body.indexOf(end)!==body.lastIndexOf(end))throw fail('卡片存在重复的段落标记。');
    return body.slice(0,current.start)+block+body.slice(current.start+current.length);
  }
  if(body.includes(begin)||body.includes(end))throw fail('卡片段落标记不完整。');
  if(current){
    return body.slice(0,current.start)+['## '+sectionTitles[key],'',block,'',''].join(nl)+body.slice(current.start+current.length);
  }
  if(!content)return body;
  return body+(body.endsWith(nl)?nl:nl+nl)+['## '+sectionTitles[key],'',block,''].join(nl);
}
function yamlFields(fields,nl){
  return yaml.dump(fields,{lineWidth:-1,noRefs:true,quotingType:"'",forceQuotes:true}).trimEnd().replaceAll('\n',nl);
}
function patchFields(metadata,fields,nl){
  for(const [key,value] of Object.entries(fields)){
    const entry=new RegExp('^'+key+':[^\r\n]*(?:\\r?\\n[ \\t]+[^\\r\\n]*)*','m');
    const formatted=yamlFields({[key]:value},nl);
    metadata=entry.test(metadata)?metadata.replace(entry,()=>formatted):metadata+nl+formatted;
  }
  return metadata;
}
function mentions(board,thread) {
  const needle = prefix + thread;
  return ['tasks','drafts'].some(kind => itemFiles(board,kind).some(file => fs.readFileSync(file,'utf8').includes(needle)));
}
function cardLocation(board,id){
  const kind=id.startsWith('TASK-')?'task':'draft';
  const files=itemFiles(board,kind==='task'?'tasks':'drafts').filter(file=>path.basename(file).toUpperCase().startsWith(id+' - '));
  if(files.length!==1)throw fail('事项文件已变化，请刷新。');
  const file=files[0],raw=fs.readFileSync(file,'utf8');
  const front=frontmatter.exec(raw);
  if(!front||parseCard(raw,kind).id!==id)throw fail('事项编号不一致，请刷新。');
  return {file,raw,front,nl:front[1].includes('\r')?'\r\n':'\n',body:raw.slice(front[0].length)};
}
function expectRevision(board,expected,revision){
  if(revision(board)!==expected)throw fail('清单已更新，请刷新后再操作。');
}
function atomicCard(file,raw,validate,create=false){
  const temp=path.join(path.dirname(file),'.task-write-'+randomUUID()+'.tmp');
  try{
    fs.writeFileSync(temp,raw,{flag:'wx'});
    validate();
    if(create)fs.linkSync(temp,file);
    else fs.renameSync(temp,file);
  }finally{fs.rmSync(temp,{force:true});}
}
function changeCard(board,id,expectedRevision,revision,transform){
  if(!/^(TASK|DRAFT)-\d+(?:\.\d+)*$/.test(id))throw fail('事项编号无效。',400);
  const card=cardLocation(board,id);
  const updated=transform(card);
  if(updated===card.raw)return;
  atomicCard(card.file,updated,()=>{
    expectRevision(board,expectedRevision,revision);
    if(fs.readFileSync(card.file,'utf8')!==card.raw)throw fail('事项刚刚更新，请刷新。');
  });
}
function rewrite(board,id,fields,sections,expected,revision){
  changeCard(board,id,expected,revision,({front,body,nl})=>{
    const metadata=patchFields(front[2],{...fields,updated_date:new Date().toISOString()},nl);
    for(const [key,content] of Object.entries(sections))body=replaceSection(body,key,content,nl);
    return front[1]+metadata+front[3]+body;
  });
}
function assign(board,id,thread,expected,revision,choices=targets){
  if(thread!==null){
    if(!choices.some(t=>t.id===thread))throw fail('无效的目标对话。',400);
    const active=availableTargets(choices);
    if(!active)throw fail('暂时无法核对对话，原归属已保留。',503);
    if(!active.some(t=>t.id===thread))throw fail('目标已归档或本机找不到，原归属已保留。',409);
  }
  const {raw}=cardLocation(board,id);
  const labels=parseCard(raw,id.startsWith('TASK-')?'task':'draft').labels.filter(label=>!label.startsWith(prefix));
  if(thread!==null)labels.push(prefix+thread);
  rewrite(board,id,{labels},{},expected,revision);
}
function nextCardId(board,kind){
  const folder=kind==='task'?'tasks':'drafts',prefix=kind.toUpperCase()+'-';
  const files=[...itemFiles(board,folder),...itemFiles(board,'archive/'+folder)];
  const numbers=files.map(file=>Number(new RegExp('^'+prefix+'(\\d+)(?:[. ]|$)','i').exec(path.basename(file))?.[1]||0));
  return prefix+(Math.max(0,...numbers)+1);
}
function createDestination(board,kind,id,title){
  const name=Array.from(title.replace(/[<>:"\/\\|?*\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim()).slice(0,65).join('').replace(/[. ]+$/g,'')||'事项';
  const folder=kind==='task'?'tasks':'drafts';
  const dir=path.join(board.board,'backlog',folder);
  fs.mkdirSync(dir,{recursive:true});
  return path.join(dir,id.toLowerCase()+' - '+name+'.md');
}
function create(board,kind,fields,description,expected,revision){
  const id=nextCardId(board,kind);
  const now=new Date().toISOString();
  const metadata={id,...fields,assignee:[],created_date:now,dependencies:[]};
  if(kind==='task')metadata.ordinal=Number(id.slice(5))*1000;
  const file=createDestination(board,kind,id,fields.title);
  const body=replaceSection('','DESCRIPTION',description,'\n');
  atomicCard(file,'---\n'+yamlFields(metadata,'\n')+'\n---\n'+body,()=>expectRevision(board,expected,revision),true);
}
function promote(board,item,labels,expected,revision){
  const draft=cardLocation(board,item.id);
  const id=nextCardId(board,'task');
  const taskFile=createDestination(board,'task',id,item.title);
  const archiveDir=path.join(board.board,'backlog','archive','drafts');
  const archiveFile=path.join(archiveDir,path.basename(draft.file));
  fs.mkdirSync(archiveDir,{recursive:true});
  if(fs.existsSync(archiveFile))throw fail('灵感的归档编号已有记录，请核对。');
  const {front,nl}=draft;
  const metadata=patchFields(front[2],{id,status:'待办',labels,updated_date:new Date().toISOString(),ordinal:Number(id.slice(5))*1000},nl);
  const notes=[item.implementationNotes,'由灵感 '+item.id+' 转入。'].filter(Boolean).join('\n\n');
  const body=replaceSection(draft.body,'NOTES',notes,nl)+nl+'<!-- project-notes-promoted: '+item.id+' -->'+nl;
  // The committed task hides the old draft even if the archive move is interrupted.
  atomicCard(taskFile,front[1]+metadata+front[3]+body,()=>{
    expectRevision(board,expected,revision);
    if(fs.readFileSync(draft.file,'utf8')!==draft.raw)throw fail('灵感刚刚更新，请刷新。');
  },true);
  try{fs.renameSync(draft.file,archiveFile);}catch(e){
    if(e.code!=='ENOENT')console.warn('Draft archive pending for '+item.id+': '+e.code);
  }
}
module.exports={readItems,targets,target,availableTargets,owner,mentions,assign,create,rewrite,promote};
