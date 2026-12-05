import { balance, checkLink, dateKey, directions, normalize, rub } from './model.js';
const $ = (selector) => document.querySelector(selector);
const form = $('#record-form');
const dialog = $('#editor');
const staticMode = document.documentElement.dataset.mode !== 'server';
const storageKey = 'business-ledger-demo-v1';
const sectionTitles = { overview: 'Сводка бизнеса', money: 'Движение денег', shipments: 'Отгрузки', debts: 'Долги', inbox: 'Входящие из Telegram' };
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const day = (offset) => dateKey(new Date(Date.now() - offset * 86400000));
const formatDate = (date) => date?.split('-').reverse().join('.') || '—';
const sum = (rows, key = 'amount') => rows.reduce((total, row) => total + row[key], 0);
const sources = { voice: 'Голосовое', file: 'Файл', text: 'Текст', manual: 'Вручную' };
const seeds = [
  { type:'money', date:day(0), party:'Маяк', direction:'in', amount:'62500', vat:'10416.67', category:'Оплата товара' },
  { type:'money', date:day(0), party:'Север', direction:'out', amount:'23700', vat:'3950', category:'Закупка' },
  { type:'money', date:day(1), party:'Вектор', direction:'in', amount:'128000', vat:'21333.33', category:'Оплата товара' },
  { type:'money', date:day(3), party:'Север', direction:'out', amount:'44700', vat:'7450', category:'Логистика' },
  { type:'shipment', date:day(0), party:'Маяк', product:'Кабель ВВГ', quantity:'500', unit:'м', price:'125' },
  { type:'shipment', date:day(1), party:'Вектор', product:'Светильник LED', quantity:'40', unit:'шт.', price:'3200' },
  { type:'debt', date:day(2), party:'Вектор', direction:'receivable', amount:'74000' },
  { type:'debt', date:day(4), party:'Север', direction:'payable', amount:'37000' },
  { type:'money', date:day(0), party:'Маяк', direction:'in', amount:'15000', category:'Аванс' }
].map((row, i) => ({ ...normalize(row), id: 'demo-' + i, status: i === 8 ? 'pending' : 'posted', source: i === 8 ? 'voice' : i === 0 ? 'text' : i === 4 ? 'file' : 'manual' }));
let records = [];
let editing = null;
const section = () => Object.hasOwn(sectionTitles, location.hash.slice(1)) ? location.hash.slice(1) : 'overview';

async function api(path, body) {
  const request = body ? { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) } : {};
  const response = await fetch('/api/' + path, request);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Запрос не выполнен');
  return data;
}
function saveLocal() { localStorage.setItem(storageKey, JSON.stringify(records)); }
async function load() {
  records = staticMode ? JSON.parse(localStorage.getItem(storageKey) || 'null') ?? seeds : await api('records');
  render();
}
function notice(message) { $('#notice').textContent = message; $('#notice').hidden = !message; }
function heading(title, route, link) {
  return `<div class="panel-top"><h2>${title}</h2>${route ? `<a href="#${route}">${link}</a>` : ''}</div>`;
}
function table(headers, rows, empty) {
  return rows.length ? `<div class="scroll"><table><thead><tr>${headers.map((value) => '<th scope="col">'+value+'</th>').join('')}</tr></thead><tbody>${rows.map((row) => '<tr>'+row.map((cell) => '<td>'+cell+'</td>').join('')+'</tr>').join('')}</tbody></table></div>` : `<p>${empty}</p>`;
}
function buttons(row) {
  return `<div class="row-actions"><button data-edit="${escape(row.id)}">Изменить</button>${row.status === 'pending' ? `<button data-review="${escape(row.id)}" data-action="posted">Подтвердить</button><button data-review="${escape(row.id)}" data-action="rejected">Отклонить</button>` : ''}</div>`;
}
function shipmentTable(rows, showActions = false) {
  return table(['Дата','Товар','Получатель','Кол-во','Цена за ед.','Сумма', ...(showActions ? ['Действия'] : [])], rows.map((r) => [
    formatDate(r.date),escape(r.product),escape(r.party),escape(r.quantity + ' ' + r.unit),rub(r.price),rub(r.amount), ...(showActions ? [buttons(r)] : [])
  ]), 'Отгрузок за период нет.');
}
function inboxRows(rows, showActions = false) {
  return rows.length ? rows.map((r) => `<div class="inbox-item"><div><strong>${sources[r.source]}</strong><small>${formatDate(r.date)} · ${escape(r.party)} · ${rub(r.amount)}</small>${showActions && r.note ? `<small>${escape(r.note)}</small>` : ''}</div><span class="pill ${r.status === 'pending' ? 'pending' : ''}">${{pending:'На проверке',posted:'Записано',rejected:'Отклонено'}[r.status]}</span>${showActions && r.status === 'pending' ? buttons(r) : ''}</div>`).join('') : '<p>Здесь появятся записи, присланные через Hermes.</p>';
}
function chart(rows) {
  const byDate = new Map();
  for (const row of rows) {
    if (!byDate.has(row.date)) byDate.set(row.date, { in:0, out:0 });
    byDate.get(row.date)[row.direction] += row.amount;
  }
  const days = [...byDate.entries()].reverse().slice(-14);
  if (!days.length) return '<p>Операций за период нет.</p>';
  const max = Math.max(1, ...days.flatMap(([, v]) => [v.in,v.out]));
  return `<div class="legend"><span>Приход</span><span>Расход</span></div><div class="chart">${days.map(([date, v]) => `<div class="bar-day" title="${formatDate(date)} · приход ${rub(v.in)} · расход ${rub(v.out)}"><div class="bars"><span class="bar" style="height:${v.in / max * 100}%"></span><span class="bar out" style="height:${v.out / max * 100}%"></span></div><span>${formatDate(date).slice(0,5)}</span></div>`).join('')}</div>`;
}
function render() {
  const route = section();
  const period = $('#period').value;
  const posted = records.filter((row) => row.status === 'posted').sort((a,b) => b.date.localeCompare(a.date));
  const recent = posted.filter((row) => period === 'all' || (row.date >= day(Number(period) - 1) && row.date <= day(0)));
  const cash = recent.filter((row) => row.type === 'money');
  const incoming = cash.filter((row) => row.direction === 'in');
  const outgoing = cash.filter((row) => row.direction === 'out');
  const debts = posted.filter((row) => row.type === 'debt');
  const open = (direction) => debts.filter((r) => r.direction === direction).reduce((total, r) => total + balance(r,posted), 0);
  const shipments = recent.filter((row) => row.type === 'shipment');
  const inbox = records.filter((r) => r.source !== 'manual').sort((a,b) => b.date.localeCompare(a.date));
  $('#heading').textContent = sectionTitles[route];
  $('#subtitle').textContent = staticMode ? 'Демонстрационные данные · изменения сохраняются в этом браузере' : 'Журнал операций и ежедневная сводка';
  $('#mode').textContent = staticMode ? 'Демонстрационная версия' : 'Рабочая панель';
  $('#period').parentElement.hidden = route === 'inbox' || route === 'debts';
  $('#add').hidden = route === 'inbox';
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === '#' + route) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  const panel = (body) => `<section class="panel">${body}</section>`;
  if (route === 'overview') {
    $('#content').innerHTML = `<div class="kpis">${[['Поступления',sum(incoming),'За выбранный период'],['Расходы',sum(outgoing),'За выбранный период'],['Мне должны',open('receivable'),'Остаток по всем записям'],['Я должен',open('payable'),'Остаток по всем записям']].map(([label, amount, hint]) => `<div class="kpi"><h3>${label}</h3><strong>${rub(amount)}</strong><small>${hint}</small></div>`).join('')}</div>
    <div class="grid">${panel(heading('Движение денег')+chart(cash))}${panel(heading('НДС за период')+`<div class="vat"><div>По продажам<strong>${rub(sum(incoming.filter((r) => r.category === 'Продажа' || r.category === 'Оплата товара'),'vat'))}</strong></div><div>По закупкам<strong>${rub(sum(outgoing.filter((r) => r.category === 'Закупка'),'vat'))}</strong></div></div><p>По НДС, указанному в денежных записях.</p>`)}</div>
    <div class="grid">${panel(heading('Последние отгрузки','shipments','Все отгрузки')+shipmentTable(shipments.slice(0,5)))}${panel(heading('Из Telegram','inbox','Все входящие')+inboxRows(inbox.slice(0,4)))}</div>`;
  } else if (route === 'money') {
    $('#content').innerHTML = panel(table(['Дата','Тип','Контрагент','Категория','Сумма','НДС','Действия'],cash.map((r)=>[formatDate(r.date),directions.money[r.direction],escape(r.party),escape(r.category),rub(r.amount),rub(r.vat),buttons(r)]),'Операций за период нет.'));
  } else if (route === 'shipments') {
    $('#content').innerHTML = panel(shipmentTable(shipments,true));
  } else if (route === 'debts') {
    $('#content').innerHTML = panel(table(['Контрагент','Тип','Срок','Исходная сумма','Остаток','Действия'],debts.map((r)=>[escape(r.party),directions.debt[r.direction],formatDate(r.due),rub(r.amount),rub(balance(r,posted)),buttons(r)]),'Долгов пока нет.'));
  } else $('#content').innerHTML = panel(inboxRows(inbox,true));
}
const input = (name, label, value='', type='text', required=true) => `<label>${label}<input name="${name}" type="${type}" value="${escape(value)}" ${required ? 'required' : ''}></label>`;
const select = (name, label, entries, value) => `<label>${label}<select name="${name}">${entries.map(([key,title]) => `<option value="${escape(key)}" ${key === value ? 'selected' : ''}>${escape(title)}</option>`).join('')}</select></label>`;
function showFields(row = {}) {
  const type = form.elements.type.value;
  const amount = (name) => row[name] == null ? '' : row[name] / 100;
  let fields = input('date','Дата',row.date || day(0),'date') + input('party','Контрагент',row.party);
  if (type !== 'shipment') fields += select('direction','Направление',Object.entries(directions[type]),row.direction) + input('amount','Сумма, ₽',amount('amount'));
  if (type === 'money') fields += select('category','Категория',['Продажа','Оплата товара','Закупка','Логистика','Налог','Зарплата','Погашение долга','Аванс','Прочее'].map((value)=>[value,value]),row.category) + input('vat','НДС, ₽',amount('vat'),'text',false)
    + select('debtId','Связанный долг',[['','Без связи'],...records.filter((item)=>item.type==='debt' && item.status==='posted').map((item)=>[item.id,item.party+' · '+directions.debt[item.direction]+' · '+rub(balance(item,records.filter((r)=>r.status==='posted')))])],row.debtId);
  if (type === 'shipment') fields += input('product','Товар',row.product) + input('quantity','Количество',row.quantity) + input('unit','Единица',row.unit || 'шт.') + input('price','Цена за единицу, ₽',amount('price'));
  if (type === 'debt') fields += input('due','Срок оплаты',row.due,'date',false);
  $('#fields').innerHTML = fields + input('note','Комментарий',row.note,'text',false);
}
function openEditor(row = null) {
  editing = row;
  $('#editor-title').textContent = row ? 'Изменить запись' : 'Новая запись';
  $('#form-error').textContent = '';
  form.elements.type.value = row?.type ?? ({ shipments:'shipment', debts:'debt' }[section()] || 'money');
  form.elements.type.disabled = Boolean(row);
  showFields(row || {});
  dialog.showModal();
}
function verifyLocal(data) {
  checkLink(data,records,editing?.id);
  if (editing?.type === 'debt' && records.some((r)=>r.debtId===editing.id && r.status==='posted')) {
    const linked = records.filter((r)=>r.debtId===editing.id && r.status==='posted');
    if (data.party!==editing.party || data.direction!==editing.direction || sum(linked)>data.amount || linked.some((r)=>r.date<data.date)) throw new Error('Проверьте уже связанные платежи');
  }
}
form.elements.type.addEventListener('change',()=>showFields());
form.addEventListener('submit',async (event)=>{
  event.preventDefault();
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    const raw = { ...Object.fromEntries(new FormData(form)),type:form.elements.type.value };
    if (staticMode) {
      const row = normalize(raw);
      verifyLocal(row);
      if (editing) records = records.map((r)=>r.id===editing.id ? {...editing,...row,debtId:row.debtId,due:row.due} : r);
      else records = [...records,{...row,id:crypto.randomUUID(),source:'manual',status:'posted'}];
      saveLocal();
    } else await api('record',{ record:raw,id:editing?.id });
    dialog.close();
    await load();
    notice('Запись сохранена.');
  } catch (error) { $('#form-error').textContent=error.message; }
  finally { submit.disabled=false; }
});
$('#content').addEventListener('click',async (event)=>{
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.edit) { openEditor(records.find((r)=>r.id===button.dataset.edit)); return; }
  if (!button.dataset.review) return;
  button.disabled=true;
  try {
    const {review:id, action:status} = button.dataset;
    if (staticMode) {
      const row=records.find((r)=>r.id===id);
      if (status==='posted') checkLink(row,records,id);
      records=records.map((r)=>r.id===id ? {...r,status} : r);
      saveLocal();
    } else await api('review',{id,status});
    await load();
    notice(status==='posted'?'Запись проведена.':'Запись отклонена.');
  } catch(error) { notice(error.message); }
  finally { button.disabled=false; }
});
$('#period').addEventListener('change',render);
$('#add').addEventListener('click',()=>openEditor());
$('#close').addEventListener('click',()=>dialog.close());
window.addEventListener('hashchange',()=>{notice('');render();});
load().catch((error)=>notice(error.message));
