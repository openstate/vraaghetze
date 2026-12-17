import { fail } from '@sveltejs/kit';
import { setFlash } from 'sveltekit-flash-message/server';
import * as moderation from '$lib/server/moderation';
import type { Actions, PageServerLoad } from './$types';
import * as politicians from '$lib/server/politicians';

export const load: PageServerLoad = async ({ parent }) => {
	const parentData = await parent();
	const questionsStatusSelect = parentData.query.questionsStatusSelect;
	const queue = await moderation.listQuestionQueue(questionsStatusSelect);
	const politiciansAndCommissions = await politicians.listActiveWithCommissions();
	return { ...politiciansAndCommissions, queue };
};

export const actions = {
	default: async ({ request, locals, cookies }) => {
		const result = await moderation.defaultQuestionModerationAction({ request, user: locals.user });
		if (result.success) {
			if (result.action == 'preview' || result.action == 'addRedaction') {
				return {
					questionId: result.questionId,
					redactedBody: result.redactedBody,
					searchTexts: result.searchTexts,
					replaceTexts: result.replaceTexts
				};
			} else if (result.action == 'redact') {
				setFlash({ type: result.flashType ?? 'neutral', message: result.message ?? '' }, cookies);
				return { questionId: result.questionId, redacted: true };
			}

			setFlash({ type: result.flashType ?? 'neutral', message: result.message ?? '' }, cookies);
			return { moderated: result.questionId };
		} else {
			return fail(result.statusCode ?? 400, { answerId: result.questionId, error: result.message });
		}
	}
} satisfies Actions;
