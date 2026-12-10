import { REMOVE_QUESTION_AFTER_WEEKS, DAY_MS } from '../src/lib/general';
import { questionsToRemove } from '../src/lib/server/questions';
import { formatDateTime } from '../src/lib/date-time';

const reminderDate = new Date(Date.now() - REMOVE_QUESTION_AFTER_WEEKS * 7 * DAY_MS);
const questions = await questionsToRemove(reminderDate);

console.info(
  `${formatDateTime(new Date())} ${questions.length} questions found to remove`
);

process.exit();