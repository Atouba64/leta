import { useRouter } from 'expo-router';

import { routes } from '@/lib/routes';
import { useSession } from '@/lib/session';
import { EmptyState, Screen } from '@/ui';

export default function NotFound() {
  const router = useRouter();
  const session = useSession();
  const role = session.status === 'signedIn' ? session.role : null;
  return (
    <Screen testID="not-found">
      <EmptyState
        icon="compass"
        title="That page isn’t here"
        body="The link may be old or mistyped."
        action={{ label: 'Go home', onPress: () => router.replace(routes.home(role)), testID: 'not-found-home' }}
      />
    </Screen>
  );
}
