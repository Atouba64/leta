import { visibleTabs } from '@/components/tabs';
import { LaunchpadDetailScreen, LaunchpadListScreen, LaunchpadReadinessScreen } from '@/features/launchpad/public';
import { fireEvent, makeSession, renderWithProviders, screen, SIGNED_OUT } from '@/test-utils';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ sourceId: 'field-nation' }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

describe('Launchpad visibility & personalization', () => {
  it('exposes Launchpad tab for guests, field technicians, and customers', () => {
    expect(visibleTabs(null).has('launchpad')).toBe(true);
    expect(visibleTabs('field_tech').has('launchpad')).toBe(true);
    expect(visibleTabs('customer').has('launchpad')).toBe(true);
  });

  it('shows a balanced Customer + Technician experience for guests', async () => {
    await renderWithProviders(<LaunchpadListScreen />, { session: SIGNED_OUT });
    expect(screen.getByTestId('launchpad-list-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('lp-guest-balanced')).toBeOnTheScreen();
    expect(screen.getByTestId('lp-guest-signup-tech')).toBeOnTheScreen();
    expect(screen.getByTestId('lp-guest-signup-customer')).toBeOnTheScreen();
    expect(screen.getByTestId('lp-open-readiness')).toBeOnTheScreen();
  });

  it('personalizes Launchpad list & state priority for a signed-in field technician', async () => {
    const techSession = makeSession({
      role: 'field_tech',
      displayName: 'Jordan Tech',
      profile: {
        role: 'field_tech',
        displayName: 'Jordan Tech',
        state: 'VA',
        zip: '24502',
        skills: ['networking', 'cabling'],
      },
    });
    await renderWithProviders(<LaunchpadListScreen />, { session: techSession });
    expect(screen.getByTestId('lp-tech-checklist')).toBeOnTheScreen();
    expect(screen.getByText(/Jordan, grow your active 1099 channels/i)).toBeOnTheScreen();
    expect(screen.getAllByText(/Matches VA/i).length).toBeGreaterThan(0);
  });

  it('fills out Customer Hiring & Vendor Launchpad for a signed-in customer', async () => {
    const customerSession = makeSession({
      role: 'customer',
      displayName: 'Sam Buyer',
      profile: {
        role: 'customer',
        displayName: 'Sam Buyer',
        companyName: 'Blue Ridge IT',
        state: 'SC',
        phone: '803-555-0199',
      },
    });
    await renderWithProviders(<LaunchpadListScreen />, { session: customerSession });
    expect(screen.getByTestId('lp-customer-checklist')).toBeOnTheScreen();
    expect(screen.getByText(/Blue Ridge IT — hiring & vendor launchpad/i)).toBeOnTheScreen();
    expect(screen.getByTestId('lp-customer-post')).toBeOnTheScreen();
    expect(screen.getByTestId('lp-customer-import')).toBeOnTheScreen();
    expect(screen.getAllByText(/Matches SC/i).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('lp-tech-checklist')).toBeNull();
  });

  it('renders Field Nation onboarding steps, fees, payment terms and requirements cleanly', async () => {
    await renderWithProviders(<LaunchpadDetailScreen />);
    expect(screen.getByTestId('launchpad-detail-screen')).toBeOnTheScreen();
    expect(screen.getAllByText(/Field Nation/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Complete tax information/i)).toBeOnTheScreen();
    expect(screen.getByText('Payment terms')).toBeOnTheScreen();
    expect(screen.getByText('Approval time')).toBeOnTheScreen();
    expect(screen.getByText(/Requirements/i)).toBeOnTheScreen();
  });

  it('supports Technician compliance readiness and Customer hiring readiness cleanly', async () => {
    await renderWithProviders(<LaunchpadReadinessScreen />, { session: SIGNED_OUT });
    expect(screen.getByTestId('launchpad-readiness-screen')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('ready-w9'));
    await fireEvent.press(screen.getByTestId('ready-save'));
    expect(screen.getByText('1 / 5')).toBeOnTheScreen();

    // Signed-in customer sees customer hiring readiness and interactive dispatch standards.
    const customerSession = makeSession({
      role: 'customer',
      profile: { role: 'customer', companyName: 'Metro Networks', state: 'GA', phone: '404-555-0123' },
    });
    await renderWithProviders(<LaunchpadReadinessScreen />, { session: customerSession });
    expect(screen.getByText(/Customer Hiring Readiness/i)).toBeOnTheScreen();
    expect(screen.getByTestId('ready-customer-card')).toBeOnTheScreen();
    expect(screen.queryByTestId('ready-w9')).toBeNull();
    await fireEvent.press(screen.getByTestId('cust-ready-brief'));
    await fireEvent.press(screen.getByTestId('cust-ready-coi'));
    await fireEvent.press(screen.getByTestId('cust-ready-terms'));
    await fireEvent.press(screen.getByTestId('cust-ready-save'));
    expect(screen.getByText('3 / 3')).toBeOnTheScreen();
  });
});
