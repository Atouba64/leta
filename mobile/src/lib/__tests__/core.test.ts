import { calculateProfit, limitFor, parseTicketText } from '@leta/core';

describe('@leta/core is consumable from the app', () => {
  it('calculateProfit', () => {
    const r = calculateProfit({ payType: 'fixed', amount: 200, estHours: 2 });
    expect(r.gross).toBe(200);
    expect(['take', 'negotiate', 'pass']).toContain(r.verdict);
    expect(r.hours.onsite).toBe(2);
  });

  it('parseTicketText', () => {
    const r = parseTicketText('Install 2 Cisco switches in Lynchburg, VA 24502. Pay: $45/hr, est 4 hours.');
    expect(r.location.state).toBe('VA');
    expect(r.skills).toContain('networking');
    expect(typeof r.confidence).toBe('number');
  });

  it('limitFor (free vs pro)', () => {
    expect(limitFor(null, 'trackerItems')).toBe(10);
    expect(limitFor(null, 'savedSearches')).toBe(1);
    expect(limitFor({ plan: 'pro', status: 'active' }, 'trackerItems')).toBe(Infinity);
    expect(limitFor({ plan: 'pro', status: 'active' }, 'savedSearches')).toBe(25);
  });
});
