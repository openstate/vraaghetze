import { remindersToPoliticians } from '$lib/server/reminders';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent }) => {
	const parentData = await parent();
	const questions = await remindersToPoliticians(parentData.reminderDate);
	return { questions };
};
