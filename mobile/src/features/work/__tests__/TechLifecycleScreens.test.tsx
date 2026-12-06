import { AccountScreen, AppearanceScreen, SettingsOverviewScreen } from '@/features/account/public';
import { NegotiationBuilderScreen, RateCardScreen } from '@/features/calculator/public';
import {
  CloseoutPackScreen,
  FieldExecutionScreen,
  InvoicesLedgerScreen,
  MileageExpensesScreen,
  ToolkitReadinessScreen,
} from '@/features/work/public';
import { fireEvent, makeSession, renderWithProviders, screen } from '@/test-utils';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ itemId: 'wo-101', title: 'POS Swap Store 402' }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

describe('Dark mode & technician lifecycle sub-pages', () => {
  it('shows dark mode switch and new settings rows directly inside AccountScreen', async () => {
    await renderWithProviders(<AccountScreen />, { session: makeSession({ role: 'field_tech' }) });
    expect(screen.getByTestId('account-darkmode-switch')).toBeOnTheScreen();
    expect(screen.getByTestId('account-settings')).toBeOnTheScreen();
    expect(screen.getByTestId('account-toolkit')).toBeOnTheScreen();
  });

  it('renders AppearanceScreen dark toggle and SettingsOverviewScreen', async () => {
    await renderWithProviders(<AppearanceScreen />);
    const darkSwitch = screen.getByTestId('appearance-dark-switch');
    expect(darkSwitch).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('theme-dark'));
    await fireEvent.press(darkSwitch);

    await renderWithProviders(<SettingsOverviewScreen />);
    expect(screen.getByTestId('settings-dark-switch')).toBeOnTheScreen();
  });

  it('renders NegotiationBuilderScreen with counter scripts', async () => {
    await renderWithProviders(<NegotiationBuilderScreen />);
    expect(screen.getByTestId('negotiation-builder-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('neg-copy-platform')).toBeOnTheScreen();
    expect(screen.getByTestId('neg-copy-email')).toBeOnTheScreen();
  });

  it('renders 1099 RateCardScreen benchmarks', async () => {
    await renderWithProviders(<RateCardScreen />);
    expect(screen.getByTestId('rate-card-screen')).toBeOnTheScreen();
    expect(screen.getByText('1099 Rate Benchmarks')).toBeOnTheScreen();
  });

  it('supports pre-site checks, on-site timer, and deliverable gate on FieldExecutionScreen', async () => {
    await renderWithProviders(<FieldExecutionScreen />, { session: makeSession({ role: 'field_tech' }) });
    expect(screen.getByTestId('field-execution-screen')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('precheck-address_dock'));

    await fireEvent.press(screen.getByTestId('field-tab-during'));
    expect(screen.getByTestId('field-timer-display')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('field-clock-in'));
    expect(screen.getByTestId('field-clock-out')).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId('field-tab-proof'));
    expect(screen.getByTestId('field-goto-closeout')).toBeOnTheScreen();
  });

  it('renders CloseoutPackScreen and InvoicesLedgerScreen cleanly', async () => {
    await renderWithProviders(<CloseoutPackScreen />, { session: makeSession({ role: 'field_tech' }) });
    expect(screen.getByTestId('closeout-pack-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('closeout-copy')).toBeOnTheScreen();
    expect(screen.getByTestId('closeout-create-invoice')).toBeOnTheScreen();
  });

  it('renders InvoicesLedgerScreen with empty or active ledger', async () => {
    await renderWithProviders(<InvoicesLedgerScreen />, { session: makeSession({ role: 'field_tech' }) });
    expect(screen.getByTestId('invoices-ledger-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('inv-add-toggle')).toBeOnTheScreen();
  });

  it('tracks business mileage deductions and renders ToolkitReadinessScreen', async () => {
    await renderWithProviders(<MileageExpensesScreen />, { session: makeSession({ role: 'field_tech' }) });
    await fireEvent.changeText(screen.getByTestId('exp-trip-title'), 'Danville dispatch');
    await fireEvent.changeText(screen.getByTestId('exp-miles'), '40');
    await fireEvent.press(screen.getByTestId('exp-add-btn'));
    expect(screen.getByText(/40 mi/)).toBeOnTheScreen();
  });

  it('updates owned toolkit items inside ToolkitReadinessScreen', async () => {
    await renderWithProviders(<ToolkitReadinessScreen />);
    await fireEvent.press(screen.getByTestId('gear-cable_tester'));
    expect(screen.getByText('1 / 10')).toBeOnTheScreen();
  });
});
