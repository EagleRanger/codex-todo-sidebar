'use strict';
const fs=require('node:fs');
const api=require('./server.cjs');

async function run(command,board,id,input){
  const p=api.projects.find(project=>project.id===board);
  if(!p||!/^TASK-\d+(?:\.\d+)*$/.test(id))throw Error('需要准确的清单和事项编号。');
  const revision=api.revision(p);
  const card=await api.detail(p,id);
  if(!['show','append','verify','finish'].includes(command))throw Error('命令应为 show、append 或 verify。');
  if(command==='finish'){
    if(input.cardVersion!==card.cardVersion)throw Error('原卡已变化，请重新读取。');
    if(card.steps.some(s=>!s.done))throw Error('仍有未核验的步骤。');
    if(typeof input.evidence!=='string'||!input.evidence.trim()||input.evidence.length>1000||/[\x00\r\n]|<!--/.test(input.evidence))throw Error('请提供实际成果和验收依据。');
    await api.mutate(p,{action:'complete',id,revision,cardVersion:card.cardVersion},
      {stepEvidence:new Date().toISOString()+' · 完成依据 · '+input.evidence.trim()});
  }else if(command!=='show'){
    if(input?.cardVersion!==card.cardVersion)throw Error('事项版本已变化，请重新读取。');
    const steps=card.steps.map(s=>({...s}));
    let stepEvidence;
    if(command==='append'){
      if(!Array.isArray(input.texts)||!input.texts.length)throw Error('请提供按顺序排列的步骤 texts。');
      for(const text of input.texts){
        if(typeof text!=='string'||!text.trim())throw Error('步骤内容为空。');
        if(!steps.some(s=>s.text===text.trim()))steps.push({text:text.trim(),done:false});
      }
      if(steps.length===card.steps.length)return run('show',board,id);
    }else{
      const index=input.step-1,step=steps[index];
      if(!Number.isInteger(input.step)||!step||step.text!==input.text)throw Error('步骤编号或原文已变化。');
      if(typeof input.evidence!=='string'||!input.evidence.trim()||input.evidence.length>1000||/[\x00\r\n]|<!--/.test(input.evidence))throw Error('请给出本步核验结果或证据路径。');
      if(step.done)throw Error('这一步已经完成，请核对原回执。');
      step.done=true;
      stepEvidence=new Date().toISOString()+' · 第 '+input.step+' 步「'+step.text+'」：'+input.evidence.trim();
    }
    await api.mutate(p,{action:'steps',id,steps,revision,cardVersion:card.cardVersion},{stepEvidence});
  }
  const saved=await api.detail(p,id);
  return {board,id,title:saved.title,status:saved.status,cardVersion:saved.cardVersion,steps:saved.steps};
}
if(require.main===module){
  const [command,board,id]=process.argv.slice(2);
  Promise.resolve().then(()=>run(command,board,id,command==='show'?null:JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''))))
    .then(result=>console.log(JSON.stringify(result,null,2)))
    .catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={run};
