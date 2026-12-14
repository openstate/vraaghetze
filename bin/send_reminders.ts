import { sendReminderToPoliticians } from '../src/lib/server/email/outbox.ts';

await sendReminderToPoliticians().catch((error) => console.error('Sending reminders to politicians failed:', error));

process.exit();