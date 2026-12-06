import { LaunchpadDetailScreen, LaunchpadListScreen, LaunchpadReadinessScreen } from '@/features/launchpad/public';
import { fireEvent, renderWithProviders, screen } from '@/test-utils';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ sourceId: 'field-nation' }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

describe('Launchpad screens', () => {
  it('renders LaunchpadListScreen with Compliance Readiness entry', async () => {
    await renderWithProviders(<LaunchpadListScreen />);
    expect(screen.getByTestId('launchpad-list-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('lp-open-readiness')).toBeOnTheScreen();
  });

  it('renders Field Nation onboarding steps ({ title, detail, url }) without React child errors', async () => {
    await renderWithProviders(<LaunchpadDetailScreen />);
    expect(screen.getByTestId('launchpad-detail-screen')).toBeOnTheScreen();
    expect(screen.getAllByText(/Field Nation/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Complete tax information/i)).toBeOnTheScreen();
  });

  it('toggles compliance readiness W-9 and saves doc details', async () => {
    await renderWithProviders(<LaunchpadReadinessScreen />);
    expect(screen.getByTestId('launchpad-readiness-screen')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('ready-w9'));
    await fireEvent.press(screen.getByTestId('ready-save'));
    expect(screen.getByText('1 / 5')).toBeOnTheScreen();
  });
});
