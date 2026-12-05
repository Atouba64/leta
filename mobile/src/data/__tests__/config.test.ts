import { deriveMobileConfig } from '@/lib/config';

describe('deriveMobileConfig', () => {
  it('forced and soft update', () => {
    expect(deriveMobileConfig({ android: { minBuild: 5 } }, 4, 'android').updateRequired).toBe(true);
    expect(deriveMobileConfig({ android: { minBuild: 4 } }, 4, 'android').updateRequired).toBe(false);
    expect(deriveMobileConfig({ android: { latestBuild: 6 } }, 4, 'android').updateAvailable).toBe(true);
    expect(deriveMobileConfig({ ios: { minBuild: 99 } }, 4, 'android').updateRequired).toBe(false);
  });
  it('maintenance and empty config', () => {
    expect(deriveMobileConfig({ maintenance: { active: true, message: 'Back soon' } }, 1).maintenance).toEqual({
      active: true,
      message: 'Back soon',
    });
    expect(deriveMobileConfig(null, 1)).toEqual(
      expect.objectContaining({ updateRequired: false, updateAvailable: false, maintenance: { active: false, message: null } })
    );
  });
});
