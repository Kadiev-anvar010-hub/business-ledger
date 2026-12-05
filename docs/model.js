export const directions = {
  money: { in: 'Приход', out: 'Расход' },
  debt: { receivable: 'Мне должны', payable: 'Я должен' }
};
export const currency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 });
export const rub = (minor) => currency.format(minor / 100);
export const dateKey = (date = new Date()) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(date);
export function money(value, label) {
  const clean = String(value ?? '').replace(',', '.');
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(clean)) throw new Error('Проверьте поле «' + label + '»');
  const [whole, cents = ''] = clean.split('.');
  return Number(whole) * 100 + Number(cents.padEnd(2, '0'));
}
function requiredText(value, label, max = 140) {
  const result = String(value ?? '').trim();
  if (!result || result.length > max) throw new Error('Проверьте поле «' + label + '»');
  return result;
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}
export function normalize(input) {
  const { type, date } = input;
  if (!['money', 'shipment', 'debt'].includes(type)) throw new Error('Неизвестный тип записи');
  if (!validDate(date)) throw new Error('Укажите дату');
  const row = { type, date, party: requiredText(input.party, 'Контрагент'), note: String(input.note ?? '').trim().slice(0, 500) };
  if (type !== 'shipment') {
    if (!Object.hasOwn(directions[type], input.direction ?? '')) throw new Error('Укажите направление');
    row.direction = input.direction;
    row.amount = money(input.amount, 'Сумма');
  }
  if (type === 'shipment') {
    row.product = requiredText(input.product, 'Товар');
    row.unit = requiredText(input.unit, 'Единица', 20);
    const quantity = String(input.quantity ?? '').replace(',', '.');
    if (!/^\d{1,8}(\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0) throw new Error('Укажите количество');
    row.quantity = Number(quantity);
    row.price = money(input.price, 'Цена за единицу');
    row.amount = Math.round(row.quantity * row.price);
    if (!Number.isSafeInteger(row.amount) || row.amount > 999999999999) throw new Error('Сумма отгрузки слишком велика');
  }
  if (row.amount <= 0) throw new Error('Сумма должна быть больше нуля');
  if (type === 'money') {
    row.vat = money(input.vat || '0', 'НДС');
    if (row.vat > row.amount) throw new Error('НДС превышает сумму операции');
    row.category = requiredText(input.category, 'Категория');
    const debtId = String(input.debtId ?? '').trim();
    if (debtId) row.debtId = debtId;
  }
  if (type === 'debt' && input.due) {
    if (!validDate(input.due) || input.due < date) throw new Error('Срок оплаты должен быть не раньше даты долга');
    row.due = input.due;
  }
  return row;
}
export function balance(debt, records) {
  return debt.amount - records.filter((row) => row.type === 'money' && row.debtId === debt.id)
    .reduce((sum, row) => sum + row.amount, 0);
}
export function checkLink(record, records, currentId) {
  if (!record.debtId) return;
  const debt = records.find((row) => row.type === 'debt' && row.id === record.debtId && row.status === 'posted');
  if (!debt || debt.party !== record.party || (debt.direction === 'receivable' ? 'in' : 'out') !== record.direction || record.date < debt.date) {
    throw new Error('Платёж должен совпадать с долгом по контрагенту, направлению и дате');
  }
  if (balance(debt, records.filter((row) => row.id !== currentId && row.status === 'posted')) < record.amount) {
    throw new Error('Платёж превышает остаток долга');
  }
}
