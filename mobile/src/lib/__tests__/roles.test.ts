import { isSupportedRole, resolveRole, roleHome } from '../session/roles';

describe('resolveRole', () => {
  it.each([
    ['staff', 'field_tech', 'staff'],
    ['staff_inactive', 'customer', 'staff_inactive'],
    ['customer', 'field_tech', 'customer'],
    ['field_tech', null, 'field_tech'],
    ['admin', 'field_tech', 'field_tech'],
    ['employee', 'customer', 'customer'],
    ['support', null, null],
    [null, 'customer', 'customer'],
    [undefined, 'remote_tech', 'remote_tech'],
    ['bogus', 'bogus', null],
    [null, null, null],
  ])('claims %p + profile %p → %p', (claims, profile, expected) => {
    expect(resolveRole(claims, profile)).toBe(expected);
  });

  it('supports only technicians and clients in v1', () => {
    expect(isSupportedRole('field_tech')).toBe(true);
    expect(isSupportedRole('customer')).toBe(true);
    expect(isSupportedRole('remote_tech')).toBe(false);
    expect(isSupportedRole('partner_dispatcher')).toBe(false);
    expect(isSupportedRole('staff')).toBe(false);
    expect(isSupportedRole(null)).toBe(false);
  });

  it('routes each role home', () => {
    expect(roleHome(null)).toBe('/jobs');
    expect(roleHome('field_tech')).toBe('/jobs');
    expect(roleHome('customer')).toBe('/client');
    expect(roleHome('staff')).toBe('/unsupported');
    expect(roleHome('partner_dispatcher')).toBe('/unsupported');
  });
});
