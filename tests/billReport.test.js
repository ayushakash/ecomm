const XLSX = require('xlsx');
const { parseAmount, parseDate, parseBillReport, hasValidAmount } = require('../utils/billReport');

describe('bill report amounts', () => {
  it.each([
    ['Rs. 20,620', 20620],
    ['Rs 20,620', 20620],
    ['20,620.50/-', 20620.5],
    ['₹ 1,00,000.00', 100000],
    ['INR 1,234.567', 1234.57],
    ['(1,200)', -1200],
    ['-1,200', -1200],
    ['(₹ 1,200.50)', -1200.5],
    ['20620', 20620],
    ['', 0],
  ])('%s → %p', (raw, expected) => {
    expect(parseAmount(raw)).toBe(expected);
  });

  it.each(['abc', '12-34', '12 34', '1.2.3', 'Rs. 20,620 / 300', '20 620 Cr'])('refuses to guess "%s"', (raw) => {
    expect(parseAmount(raw)).toBeNull();
  });
});

describe('bill report dates', () => {
  it.each([
    ['15/11/2026', '2026-11-15'],
    ['15 Nov 26', '2026-11-15'],
    ['29-02-2028', '2028-02-29'],
    ['31.12.2026', '2026-12-31'],
  ])('%s → %s', (raw, iso) => {
    expect(parseDate(raw)).toBe(iso);
  });

  it.each(['31/02/2026', '29/02/2026', '31 Apr 2026', '00/01/2026', '12/13/2026', 'Total'])('rejects %s', (raw) => {
    expect(parseDate(raw)).toBeNull();
  });
});

describe('parseBillReport', () => {
  it('reads formatted amounts, keeps the credit-note sign and drops impossible dates', () => {
    const csv = [
      'Invoice No,Date,Party Name,Phone,Txn Type,Total,Received,Balance',
      'B1,15/11/2026,QA One,6000000201,Sale,"Rs. 20,620",0,"Rs. 20,620"',
      'B2,15/11/2026,QA Two,6000000202,Sale,"20,620.50/-",0,0',
      'B3,15/11/2026,QA Three,6000000203,Sale,"₹ 1,00,000.00",50000,"50,000"',
      'B4,31/02/2026,QA Four,6000000204,Sale,1000,1000,0',
      'B5,15/11/2026,QA Five,6000000205,Sale,"(1,200)",0,0',
      'B6,15/11/2026,QA Six,6000000206,Sale,"twelve",0,0',
    ].join('\n');
    const wb = XLSX.read(csv, { type: 'string', raw: true });
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const parsed = parseBillReport(buffer);
    const { bills } = parsed;
    const byNo = Object.fromEntries(bills.map((b) => [b.billNo, b]));

    expect(byNo.B1.total).toBe(20620);
    expect(byNo.B1.balance).toBe(20620);
    expect(byNo.B2.total).toBe(20620.5);
    expect(byNo.B3).toMatchObject({ total: 100000, received: 50000, balance: 50000 });
    expect(byNo.B4).toBeUndefined();
    expect(parsed.rejected).toEqual([{ billNo: 'B4', reason: 'bad_date', value: '31/02/2026' }]);
    expect(byNo.B5.total).toBe(-1200);
    expect(byNo.B6.total).toBeNull();

    expect(hasValidAmount(byNo.B1)).toBe(true);
    expect(hasValidAmount(byNo.B5)).toBe(false);
    expect(hasValidAmount(byNo.B6)).toBe(false);
  });

  it('reads a UTF-8 CSV upload with ₹ amounts as exported by billing apps', () => {
    const csv = [
      'Invoice No,Date,Party Name,Phone,Txn Type,Total,Received,Balance',
      'C1,15/11/2026,राम,6000000211,Sale,"₹ 1,00,000.00",0,"₹ 1,00,000.00"',
      'C2,15/11/2026,Shyam,6000000212,Sale,-₹500,0,0',
    ].join('\n');
    const { bills } = parseBillReport(Buffer.from(csv, 'utf8'));
    expect(bills.map((b) => [b.billNo, b.partyName, b.total])).toEqual([['C1', 'राम', 100000], ['C2', 'Shyam', -500]]);
  });
});
