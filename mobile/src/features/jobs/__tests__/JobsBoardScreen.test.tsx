import { JobsBoardScreen } from '@/features/jobs/public';
import { fireEvent, makeJob, makeSession, renderWithProviders, screen } from '@/test-utils';

const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
}));

describe('JobsBoardScreen', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockReplace.mockClear();
  });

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
  const bidJob = makeJob({
    id: 'dc-bid-1',
    title: 'Campus Fiber & Switch RFP',
    summary: 'Supply and install core switches',
    sourceId: 'dc-ocp',
    sourceName: 'DC OCP',
    applyMode: 'external_guided',
    kind: 'bid',
    location: { city: 'Washington', state: 'DC', zip: null, remote: false, lat: null, lng: null },
    skills: ['networking'],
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

  it('lets Guests browse, open details, filter Gov Bids / SE & DMV, access Saved/Tracker, and prompt sign-in for Save search', async () => {
    await renderWithProviders(<JobsBoardScreen />, {
      feed: { jobs: [cablingJob, posJob, bidJob], status: 'ready', usingPublicFallback: true },
    });

    expect(screen.getByTestId('jobs-count')).toHaveTextContent('3 opportunities · Live public & gov feeds');

    await fireEvent.press(screen.getByTestId('job-card-dc-bid-1'));
    expect(mockPush).toHaveBeenCalledWith('/jobs/dc-bid-1');

    await fireEvent.press(screen.getByTestId('chip-bids'));
    expect(screen.getByTestId('job-card-dc-bid-1')).toBeOnTheScreen();
    expect(screen.queryByTestId('job-card-ext-pos-1')).toBeNull();

    await fireEvent.press(screen.getByTestId('jobs-saved-link'));
    expect(mockPush).toHaveBeenCalledWith('/jobs/saved');

    await fireEvent.press(screen.getByTestId('jobs-tracker-link'));
    expect(mockPush).toHaveBeenCalledWith('/jobs/tracker');

    await fireEvent.press(screen.getByTestId('jobs-save-search'));
    expect(mockPush).toHaveBeenCalledWith('/sign-in?next=%2Fjobs');
  });
});
