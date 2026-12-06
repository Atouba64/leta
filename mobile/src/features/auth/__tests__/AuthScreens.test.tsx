import { SignUpScreen, UnsupportedRoleScreen } from '@/features/auth/public';
import { fireEvent, makeSession, renderWithProviders, screen } from '@/test-utils';

const mockReplace = jest.fn();
const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
}));

describe('Auth screens', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockReplace.mockClear();
  });

  it('validates password length and exposes role, phone, ZIP and skill pickers on sign-up', async () => {
    await renderWithProviders(<SignUpScreen />);
    expect(screen.getByTestId('signup-role-tech')).toBeOnTheScreen();
    expect(screen.getByTestId('signup-phone')).toBeOnTheScreen();
    expect(screen.getByTestId('signup-zip')).toBeOnTheScreen();
    expect(screen.getByTestId('signup-skill-networking')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByTestId('signup-name'), 'Jordan Tech');
    await fireEvent.changeText(screen.getByTestId('signup-email'), 'jordan@example.com');
    await fireEvent.changeText(screen.getByTestId('signup-password'), 'short');
    await fireEvent.press(screen.getByTestId('signup-submit'));
    expect(screen.getByText('Use at least 8 characters for your password.')).toBeOnTheScreen();
  });

  it('guides Leta staff accounts to the web console cleanly', async () => {
    await renderWithProviders(<UnsupportedRoleScreen />, {
      session: makeSession({ role: 'staff', supported: false }),
    });
    expect(screen.getByTestId('unsupported-open-web')).toBeOnTheScreen();
    expect(screen.getByTestId('unsupported-signout')).toBeOnTheScreen();
  });
});
