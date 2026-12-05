import { JobCard } from '@/features/jobs/public';
import { fireEvent, makeJob, renderWithProviders, screen } from '@/test-utils';

describe('JobCard (harness smoke test)', () => {
  it('renders the job and toggles save through the injected store', async () => {
    const toggle = jest.fn(async () => 'saved' as const);
    const job = makeJob({ id: 'j1', title: 'Rack and stack', pay: { min: 40, max: null, period: 'hour' } });
    await renderWithProviders(<JobCard job={job} testID="card" />, {
      stores: { savedJobs: { isSaved: () => false, toggle } },
    });
    expect(screen.getByText('Rack and stack')).toBeOnTheScreen();
    expect(screen.getByText('Lynchburg, VA')).toBeOnTheScreen();
    expect(screen.getByText('$40/hr')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Save Rack and stack'));
    expect(toggle).toHaveBeenCalledWith(job);
  });
});
