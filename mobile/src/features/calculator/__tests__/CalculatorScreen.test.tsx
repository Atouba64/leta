import { CalculatorScreen } from '@/features/calculator/public';
import { fireEvent, renderWithProviders, screen } from '@/test-utils';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

describe('CalculatorScreen', () => {
  it('parses pasted ticket text and calculates verdict', async () => {
    await renderWithProviders(<CalculatorScreen />);
    await fireEvent.changeText(
      screen.getByTestId('calc-paste'),
      'Install 2 Cisco switches\n$250 flat, 2 hours estimated\nDanville, VA 24541 — 20 miles away'
    );
    await fireEvent.press(screen.getByTestId('calc-parse-btn'));
    expect(screen.getByTestId('calc-amount').props.value).toBe('250');
    expect(screen.getByText(/TAKE ·/)).toBeOnTheScreen();
  });
});
