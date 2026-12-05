import { AppError } from '@/lib/errors';

import { sanitizeProfilePatch } from '../profile';

describe('sanitizeProfilePatch', () => {
  it('trims and normalises allowed keys', () => {
    expect(
      sanitizeProfilePatch({
        displayName: '  Sam  ',
        state: 'va',
        zip: '',
        city: ' Lynchburg ',
        skills: ['networking', 'networking', 'cabling'],
        certifications: [' CompTIA A+ ', 'comptia a+', ''],
        radiusMiles: 25,
      })
    ).toEqual({
      displayName: 'Sam',
      state: 'VA',
      zip: null,
      city: 'Lynchburg',
      skills: ['networking', 'cabling'],
      certifications: ['CompTIA A+'],
      radiusMiles: 25,
    });
  });

  const bad: [string, Record<string, unknown>][] = [
    ['protected key', { role: 'customer' }],
    ['unknown key', { plan: 'pro' }],
    ['long name', { displayName: 'x'.repeat(121) }],
    ['empty name', { displayName: '   ' }],
    ['bad zip', { zip: '1234' }],
    ['bad state', { state: 'ZZ' }],
    ['unknown skill', { skills: ['hacking'] }],
    ['too many certs', { certifications: Array.from({ length: 21 }, (_, i) => `C${i}`) }],
    ['long cert', { certifications: ['x'.repeat(81)] }],
    ['long bio', { bio: 'x'.repeat(1001) }],
    ['bad radius', { radiusMiles: 0 }],
    ['bad prefs', { notificationPrefs: { applications: 'yes' } }],
  ];
  it.each(bad)('rejects %s', (_label, patch) => {
    expect(() => sanitizeProfilePatch(patch as never)).toThrow(AppError);
  });
});
