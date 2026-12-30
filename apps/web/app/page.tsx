import { AppShell } from '../components/app-shell';
import { OperationsHome } from '../components/operations-home';
import { prepareHomeContent } from '../lib/home-bootstrap';
import { readLocalOperationsFeed, readOperationsFeed } from '../lib/operations-content';
import { readOperationsStrongReminderItems } from '../lib/operations-reminders';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const content = await prepareHomeContent(
    readLocalOperationsFeed(),
    readOperationsFeed(),
    readOperationsStrongReminderItems(),
  );

  return (
    <AppShell active="operations">
      <OperationsHome {...content} />
    </AppShell>
  );
}
