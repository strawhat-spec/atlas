'use strict';
const $ = id => document.getElementById(id);
const el = (tag, text = '') => {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
};
async function api(route = 'state', data) {
  const res = await fetch('/api/' + route, data === undefined ? {} : {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data)
  });
  const result = await res.json();
  if (!res.ok) throw Error(result.error || 'Unable to process request');
  return result;
}
function bind(control, action) {
  if (typeof control === 'string') control = $(control);
  control.onclick = async () => {
    control.disabled = true;
    $('status').textContent = 'Working…';
    try {
      const message = await action();
      $('status').textContent = typeof message === 'string' ? message : 'Updated';
    } catch (err) {
      $('status').textContent = err.message;
    } finally {
      control.disabled = false;
    }
  };
}
function button(text, action) {
  const b = el('button', text);
  b.className = 'minor';
  bind(b, action);
  return b;
}
function card(id, heading, text) {
  const item = el('article');
  item.append(el('h3', heading), el('p', text));
  $(id).append(item);
  return item;
}
function bytes(file) {
  if (file.size > 5242880) throw Error('Choose a file up to 5 MiB');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(Error('File read failed'));
    reader.readAsDataURL(file);
  });
}
function save(name, content, type = 'text/plain') {
  const link = el('a');
  link.href = URL.createObjectURL(new Blob([content], {type}));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}

const route=location.pathname.slice(1);
const feedback=message=>$('status').textContent=message;
function option(select,label,value){
  const opt=el('option',label); opt.value=value; select.append(opt);
}
function renderList(items,draw){
  $('list').replaceChildren();
  for(const item of items)draw(item);
}
async function start(){
  const state=await api();

  $('count').textContent=state.length+' documents';
  function askAbout(id){sessionStorage.setItem('atlas.doc',id);location.assign('/ask')}
  if(!route){
    $('sample').onclick=()=>{$('name').value='Launch notes';$('notes').value='The review is on Friday.\n---\nThe project launch is in May.'};
    bind('add',async()=>askAbout((await api('documents',{name:$('name').value,text:$('notes').value})).id));
    bind('upload',async()=>{
      const f=$('file').files[0];
      if(!f)throw Error('Select a document first.');
      askAbout((await api('documents',{name:f.name,data:await bytes(f)})).id);
    });
  }else if(route==='library'){
    const render=()=>renderList(state.filter(d=>d.name.toLowerCase().includes($('find').value.toLowerCase())),d=>{
      const a=card('list',d.name,d.passages+' passages · '+d.created+' UTC');
      a.append(button('Ask this source',()=>askAbout(d.id)),button('Remove',async()=>{
        if(confirm('Remove this source and its index?')){await api('delete',{id:d.id});location.reload()}
      }));
    });
    $('find').oninput=render;render();
  }else{
    if(!state.length){location.replace('/');return}
    for(const d of state)option($('doc'),d.name,d.id);
    const saved=sessionStorage.getItem('atlas.doc');
    if(state.some(d=>String(d.id)===saved))$('doc').value=saved;
    const reset=()=>{$('answers').replaceChildren();$('query').value='';sessionStorage.setItem('atlas.doc',$('doc').value)};
    $('doc').onchange=reset;$('clear').onclick=reset;
    for(const mode of ['ask','search','related'])bind(mode,async()=>{
      const query=$('query').value.trim(),doc=Number($('doc').value);
      const controls=['doc','ask','search','related','clear'].map($);
      controls.forEach(c=>c.disabled=true);
      try{
        const res=await api(mode==='ask'?'chat':mode,{query,doc});
        const a=el('article');
        a.append(el('h3',query),el('strong',res.mode||'Source matches'));
        if(mode==='ask')a.append(el('p',res.answer||'No supporting passage found. Try different terms.'));
        if(!res.sources.length&&mode!=='ask')a.append(el('p','No matching passages.'));
        res.sources.forEach((r,i)=>{
          a.append(el('p','['+(i+1)+'] '+r.body),button(r.name+' · '+r.location,async()=>{
            const parts=await api('passage',r);
            $('passage').replaceChildren(...parts.map(x=>el(x.body===r.body?'mark':'p',x.body)));
            $('dialog').showModal();$('passage').querySelector('mark')?.scrollIntoView({block:'center'});
          }));
        });
        $('answers').prepend(a);$('query').value='';
        a.scrollIntoView({block:'nearest'});
        return res.sources.length+' supporting passages';
      }finally{controls.forEach(c=>c.disabled=false)}
    });
    $('query').onkeydown=e=>{if(e.key==='Enter')$('ask').click()};
  }

}
start().catch(e=>feedback(e.message));
