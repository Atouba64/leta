import { routes, toPath, withQuery } from '../routes';

describe('routes', () => {
  it('builds plain paths', () => {
    expect(routes.job('abc')).toBe('/jobs/abc');
    expect(routes.job('a/b c')).toBe('/jobs/a%2Fb%20c');
    expect(routes.jobApply('abc')).toBe('/jobs/abc/apply');
    expect(routes.trackerItem('new', { jobId: 'j1', title: 'A & B' })).toBe('/work/tracker/new?jobId=j1&title=A%20%26%20B');
    expect(routes.signIn('/work')).toBe('/sign-in?next=%2Fwork');
    expect(routes.signIn()).toBe('/sign-in');
    expect(routes.jobs({ q: 'fiber', state: '' })).toBe('/jobs?q=fiber');
    expect(routes.launchpad()).toBe('/launchpad');
    expect(routes.supportNew({ category: 'account' })).toBe('/account/support/new?category=account');
    expect(routes.notificationSettings()).toBe('/account/notifications');
  });

  it('home by role', () => {
    expect(routes.home(null)).toBe('/jobs');
    expect(routes.home('field_tech')).toBe('/jobs');
    expect(routes.home('customer')).toBe('/client');
    expect(routes.home('remote_tech')).toBe('/unsupported');
  });

  it('withQuery skips empty values and toPath handles objects', () => {
    expect(withQuery('/x', { a: 1, b: null, c: undefined, d: '', e: true })).toBe('/x?a=1&e=true');
    expect(toPath({ pathname: '/jobs/[id]', params: { id: 'a b', q: 'x' } } as never)).toBe('/jobs/a%20b?q=x');
    expect(toPath('/jobs')).toBe('/jobs');
  });
});
