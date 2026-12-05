import { FLAGS, resolveFlag, type FlagName } from '../flags';

describe('resolveFlag', () => {
  const unbuilt = (Object.keys(FLAGS) as FlagName[]).filter((f) => !FLAGS[f].built);

  it('has unbuilt v1.1 flags', () => {
    expect(unbuilt).toEqual(expect.arrayContaining(['onDemand', 'googleSignIn', 'ticketOcr']));
  });

  it.each(unbuilt)('%s cannot be enabled remotely or by override', (f) => {
    expect(resolveFlag(f, { [f]: true })).toBe(false);
    expect(resolveFlag(f, { [f]: true }, { [f]: true })).toBe(false);
  });

  it('built flags use remote, then default', () => {
    expect(resolveFlag('applyInLeta', null)).toBe(true);
    expect(resolveFlag('applyInLeta', { applyInLeta: false })).toBe(false);
    expect(resolveFlag('pushNotifications', null)).toBe(false);
    expect(resolveFlag('pushNotifications', { pushNotifications: true })).toBe(true);
  });

  it('overrides win over remote for built flags', () => {
    expect(resolveFlag('applyInLeta', { applyInLeta: true }, { applyInLeta: false })).toBe(false);
  });

  it('ignores non-boolean remote values', () => {
    expect(resolveFlag('applyInLeta', { applyInLeta: 'no' as unknown as boolean })).toBe(true);
  });
});
