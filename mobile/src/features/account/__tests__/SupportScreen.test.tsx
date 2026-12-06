import { SupportListScreen } from '@/features/account/public';
import { makeSession, renderWithProviders, screen } from '@/test-utils';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

describe('SupportListScreen', () => {
  it('shows 1-tap Call, SMS, and Email Leta Dispatch actions', async () => {
    await renderWithProviders(<SupportListScreen />, {
      session: makeSession({ role: 'field_tech' }),
    });
    expect(screen.getByTestId('support-call-btn')).toBeOnTheScreen();
    expect(screen.getByTestId('support-sms-btn')).toBeOnTheScreen();
    expect(screen.getByTestId('support-email-btn')).toBeOnTheScreen();
    expect(screen.getByText(/\(470\) 252-6681/)).toBeOnTheScreen();
  });
});
