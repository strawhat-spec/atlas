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
async function refresh() {
  const docs = await api();
  $('library').replaceChildren();
  $('count').textContent = docs.length + ' documents';
  $('total').textContent=docs.reduce((sum,d)=>sum+d.passages,0)+' passages';
  for (const d of docs) {
    const box = card('library', d.name, d.passages + ' passages');
    box.append(button('Remove', async () => {
      if (!confirm('Remove this document and its index?')) return 'Cancelled';
      await api('delete', {id:d.id});
      $('results').replaceChildren();
      await refresh();
    }));
  }
}
bind('add', async () => {
  const f = $('file').files[0];
  const payload = f ? {name:f.name, data:await bytes(f)} : {name:$('name').value, text:$('notes').value};
  await api('documents', payload);
  $('file').value = '';
  await refresh();
  return 'Indexed ' + payload.name;
});
for (const mode of ['ask','search','related']) bind(mode, async () => {
  $('results').replaceChildren();
  const {sources,answer} = await api(mode, {query:$('query').value});
  if (!answer) return 'No supported answer in this library.';
  for (const [i,r] of sources.entries()) {
    const row = card('results', r.name + ' · ' + r.location+(r.similarity ? ' · relevance '+r.similarity : ''), r.body);
    if (!i && mode === 'ask') row.prepend(el('strong','Top matching extract'));
    row.append(button('Open evidence', async () => {
      const parts = await api('passage', r);
      const body = $('passage');
      body.replaceChildren();
      for (const x of parts) body.append(el(x.body === r.body ? 'mark' : 'p',x.body));
      $('dialog').showModal();
      body.querySelector('mark')?.scrollIntoView({block:'center'});
    }));
  }
  return sources.length + ' matching extracts';
});

refresh().catch(err => $('status').textContent = err.message);

$('query').onkeydown=e=>{if(e.key==='Enter') $('ask').click()};