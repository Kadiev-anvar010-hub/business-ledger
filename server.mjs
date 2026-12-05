import http from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalize, checkLink } from './docs/model.js';

const { LEDGER_USER, LEDGER_PASSWORD, LEDGER_INGEST_TOKEN, LEDGER_ORIGIN, LEDGER_DB = 'data/ledger.sqlite', PORT = '8787' } = process.env;
if (!LEDGER_USER || !LEDGER_PASSWORD || LEDGER_PASSWORD.length < 16 || LEDGER_INGEST_TOKEN && LEDGER_INGEST_TOKEN.length < 32) {
  throw new Error('Задайте LEDGER_USER и LEDGER_PASSWORD (от 16 символов). Для интеграции задайте LEDGER_INGEST_TOKEN (от 32 символов).');
}
const origin = new URL(LEDGER_ORIGIN || 'http://localhost:' + PORT).origin;
const digest = (value) => createHash('sha256').update(value).digest();
const equals = (value, expected) => timingSafeEqual(digest(value ?? ''), digest(expected));
const credentials = 'Basic ' + Buffer.from(LEDGER_USER + ':' + LEDGER_PASSWORD).toString('base64');
await mkdir(dirname(resolve(LEDGER_DB)),{recursive:true, mode:0o700});
process.umask(0o077);
const db = new DatabaseSync(LEDGER_DB);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, status TEXT NOT NULL,
    payload TEXT NOT NULL, ingest_key TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY, record_id TEXT NOT NULL, event TEXT NOT NULL,
    snapshot TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);
const all = db.prepare('SELECT id, source, status, payload FROM records ORDER BY created_at DESC, rowid DESC');
const byId = db.prepare('SELECT id, source, status, payload FROM records WHERE id = ?');
const byIngest = db.prepare('SELECT id, status FROM records WHERE ingest_key = ?');
const insert = db.prepare('INSERT INTO records (id,source,status,payload,ingest_key) VALUES (?,?,?,?,?)');
const edit = db.prepare('UPDATE records SET payload=? WHERE id=?');
const review = db.prepare('UPDATE records SET status=? WHERE id=?');
const audit = db.prepare('INSERT INTO audit (record_id,event,snapshot) VALUES (?,?,?)');
const unpack = ({payload,...row}) => ({...JSON.parse(payload),...row});
const getRecords = () => all.all().map(unpack);
const headers = {
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
};
const assets = new Map([
  ['/', ['index.html','text/html']], ['/style.css',['style.css','text/css']],
  ['/app.js',['app.js','text/javascript']], ['/model.js',['model.js','text/javascript']]
]);
function respond(res,status,data,type='application/json',extra={}) {
  res.writeHead(status,{...headers,'Content-Type':type+'; charset=utf-8',...extra});
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
}
function inputError(message, status=400) { return Object.assign(new Error(message), { status }); }
async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw inputError('Ожидается JSON',415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32000) throw inputError('Слишком большой запрос',413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch { throw inputError('Некорректный JSON'); }
}
function atomic(operation) {
  db.exec('BEGIN IMMEDIATE');
  try { const result=operation(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function validated(operation) {
  try { return operation(); }
  catch (error) { throw inputError(error.message); }
}
function writeRecord(body) {
  const { id } = body;
  if (!body.record || typeof body.record!=='object' || (id != null && typeof id!=='string')) throw inputError('Укажите запись');
  const next=validated(()=>normalize(body.record));
  return atomic(()=>{
    const current=id ? byId.get(id) : null;
    if (id && !current) throw inputError('Запись не найдена',404);
    const previous=current && unpack(current);
    if (previous && (previous.status==='rejected' || previous.type!==next.type)) throw inputError('Изменение записи недоступно');
    const rows=getRecords();
    // Pending drafts reserve no balance. Review validates against posted entries again.
    validated(()=>checkLink(next,rows,id));
    if (next.type==='debt' && id) {
      const linked=rows.filter((r)=>r.debtId===id && r.status==='posted');
      if (linked.some((r)=>r.date<next.date || r.party!==next.party || r.direction!==(next.direction==='receivable'?'in':'out')) ||
          linked.reduce((sum,r)=>sum+r.amount,0)>next.amount) throw inputError('Проверьте уже связанные платежи');
    }
    const key=id || randomUUID();
    if (previous) edit.run(JSON.stringify(next),key);
    else insert.run(key,'manual','posted',JSON.stringify(next),null);
    audit.run(key,previous?'edit':'create',JSON.stringify(previous || next));
    return {id:key};
  });
}
function ingest(body) {
  const { source, externalId } = body;
  if (!['text','voice','file'].includes(source) || typeof externalId!=='string' || !externalId.trim() || externalId.length>180) throw inputError('Укажите источник и уникальный идентификатор сообщения');
  if (!body.record || typeof body.record!=='object') throw inputError('Укажите запись');
  return atomic(()=>{
    const existing = byIngest.get(externalId);
    if (existing) return {...existing, duplicate:true};
    const row=validated(()=>normalize(body.record));
    const id=randomUUID();
    insert.run(id,source,'pending',JSON.stringify(row),externalId);
    audit.run(id,'ingest',JSON.stringify(row));
    return {id,status:'pending'};
  });
}
function reviewRecord(body) {
  if (typeof body.id !== 'string' || !['posted','rejected'].includes(body.status)) throw inputError('Некорректное действие');
  return atomic(()=>{
    const row=byId.get(body.id);
    if (!row) throw inputError('Запись не найдена',404);
    if (row.status!=='pending') throw inputError('Запись уже обработана',409);
    if (body.status==='posted') validated(()=>checkLink(unpack(row),getRecords(),row.id));
    review.run(body.status,body.id);
    audit.run(body.id,body.status,row.payload);
    return {id:body.id,status:body.status};
  });
}

http.createServer(async (req,res)=>{
  try {
    const path=new URL(req.url,origin).pathname;
    const ingestion=path==='/api/ingest';
    if (ingestion) {
      if (!LEDGER_INGEST_TOKEN || !equals(req.headers.authorization,'Bearer '+LEDGER_INGEST_TOKEN)) return respond(res,401,{error:'Доступ запрещён'});
    } else if (!equals(req.headers.authorization,credentials)) {
      return respond(res,401,{error:'Требуется вход'},'application/json',{'WWW-Authenticate':'Basic realm="Business Ledger", charset="UTF-8"'});
    }
    if (req.method==='POST') {
      if (!ingestion && req.headers.origin!==origin) return respond(res,403,{error:'Источник запроса не разрешён'});
      const operation = { '/api/record':writeRecord, '/api/review':reviewRecord, '/api/ingest':ingest }[path];
      if (!operation) return respond(res,404,{error:'Страница не найдена'});
      return respond(res,200,operation(await readJson(req)));
    }
    if (req.method!=='GET') return respond(res,405,{error:'Метод не поддерживается'});
    if (path==='/api/records') return respond(res,200,getRecords());
    const asset=assets.get(path);
    if (!asset) return respond(res,404,{error:'Страница не найдена'});
    const [file,type]=asset;
    let contents=await readFile(new URL('./docs/'+file,import.meta.url),'utf8');
    if (file==='index.html') contents=contents.replace('<html lang="ru">','<html lang="ru" data-mode="server">');
    respond(res,200,contents,type);
  } catch (error) {
    if (!error.status) console.error(error);
    respond(res,error.status || 500,{error:error.status ? error.message : 'Ошибка сервера'});
  }
}).listen(Number(PORT),'127.0.0.1',()=>console.log('Бизнес-учёт запущен на '+origin));
