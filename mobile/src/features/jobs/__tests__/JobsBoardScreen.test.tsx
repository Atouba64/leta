import { JobsBoardScreen } from '@/features/jobs/public';
import { fireEvent, makeJob, makeSession, renderWithProviders, screen } from '@/test-utils';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

describe('JobsBoardScreen', () => {
  const cablingJob = makeJob({
    id: 'leta-cab-1',
    title: 'Low-Voltage Cat6 Technician',
    summary: 'Pull Cat6 ethernet drops and mount APs',
    sourceId: 'leta',
    sourceName: 'Leta',
    applyMode: 'leta',
    kind: 'gig',
    location: { city: 'Danville', state: 'VA', zip: '24541', remote: false, lat: null, lng: null },
    skills: ['cabling'],
  });
  const posJob = makeJob({
    id: 'ext-pos-1',
    title: 'Verifone POS Swap',
    summary: 'Replace pinpad at retail store',
    sourceId: 'workmarket',
    sourceName: 'WorkMarket',
    applyMode: 'external_guided',
    kind: 'contract',
    location: { city: 'Atlanta', state: 'GA', zip: '30301', remote: false, lat: null, lng: null },
    skills: ['pos'],
  });

  it('filters adaptively for tools, ZIP codes, and typos without dead-ending', async () => {
    await renderWithProviders(<JobsBoardScreen />, {
      session: makeSession({
        role: 'field_tech',
        profile: { skills: ['cabling'], state: 'VA', zip: '24541' },
      }),
      feed: { jobs: [cablingJob, posJob], status: 'ready' },
    });

    expect(screen.getByTestId('jobs-count')).toHaveTextContent('2 opportunities');

    const input = screen.getByTestId('jobs-search-input');
    await fireEvent.changeText(input, 'crimper 24541');
    expect(screen.getByTestId('job-card-leta-cab-1')).toBeOnTheScreen();
    expect(screen.queryByTestId('job-card-ext-pos-1')).toBeNull();

    await fireEvent.changeText(input, 'clover ga');
    expect(screen.getByTestId('job-card-ext-pos-1')).toBeOnTheScreen();
  });

  it('filters to Apply in Leta opportunities with one tap', async () => {
    await renderWithProviders(<JobsBoardScreen />, {
      feed: { jobs: [cablingJob, posJob], status: 'ready' },
    });

    await fireEvent.press(screen.getByTestId('chip-apply-leta'));
    expect(screen.getByTestId('job-card-leta-cab-1')).toBeOnTheScreen();
    expect(screen.queryByTestId('job-card-ext-pos-1')).toBeNull();
  });
});
