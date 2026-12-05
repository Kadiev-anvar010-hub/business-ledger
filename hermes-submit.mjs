import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

try {
  const credentialPath = join(homedir(), '.config/business-ledger/token');
  const token = (await readFile(credentialPath, 'utf8')).trim();
  const payload = JSON.parse(readFileSync(0, 'utf8'));
  const response = await fetch('http://127.0.0.1:8787/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Сервер отклонил запись');
  console.log(JSON.stringify({ id:result.id, status:result.status, duplicate:result.duplicate === true }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
