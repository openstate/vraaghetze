import { z } from 'zod';

export const rejectionKeys = [
	'spam_promotion',
	'duplicate',
	'duplicate_pending',
	'no_question',
	'personal_attack',
	'defamation',
	'threatening',
	'offensive',
	'victimizing',
	'professional_secrecy',
	'not_relevant',
	'privacy_others',
	'personal_data',
	'no_author',
	'invitation'
] as const;

export type rejectionKeyType = (typeof rejectionKeys)[number];
type rejectionReasonsType = Record<rejectionKeyType, string>;
export const rejectionReasons: rejectionReasonsType = {
	spam_promotion: '1. Je vraag is als spam beoordeeld.',
	duplicate: '2a. Deze vraag is eerder gesteld en beantwoord.',
	duplicate_pending: '2b. Deze vraag is eerder gesteld (maar nog niet beantwoord).',
	no_question: '3. Het bericht bevat geen beantwoordbare vraag.',
	personal_attack: '4. Je vraag bevat beledigende taal.',
	defamation: '5. Je vraag bevat niet-onderbouwde beschuldigingen.',
	threatening: '6. Je vraag bevat een dreiging met geweld.',
	offensive: '7. Je vraag bevat elementen van haat, onderdrukking of discriminatie.',
	victimizing: '8. Je vraag bevat negatieve bejegening van slachtoffers van ernstig leed.',
	professional_secrecy: '9. Je vraag bevat vertrouwelijke informatie en schendt het beroepsgeheim.',
	not_relevant: '10. Je vraag heeft geen betrekking op het Kamerlidmaatschap.',
	privacy_others: '11. Je vraag bevat details over het privéleven van anderen.',
	personal_data: '12. Je vraag bevat gevoelige persoons- of contactgegevens.',
	no_author: '13. De vraag is niet vanuit een persoonlijk account gesteld.',
	invitation: '14. De vraag is een uitnodiging voor een gesprek, bezoek of bijeenkomst.'
};

export const hiddenRejectionKeys = ['politician_change_rejected'] as const;

export type hiddenRejectionKeyType = (typeof hiddenRejectionKeys)[number];
type hiddenRejectionReasonsType = Record<hiddenRejectionKeyType, string>;
export const hiddenRejectionReasons: hiddenRejectionReasonsType = {
	politician_change_rejected: 'De vraag is aan het verkeerde Kamerlid gesteld.'
};

export type allRejectionKeyType = rejectionKeyType | hiddenRejectionKeyType;
type allRejectionReasonsType = Record<allRejectionKeyType, string>;
export const allRejectionReasons: allRejectionReasonsType = {
	...rejectionReasons,
	...hiddenRejectionReasons
};

export const rejectionReasonTexts = (rejectionReason?: string | null) => {
	if (!rejectionReason) return [];

	const reasons: allRejectionKeyType[] = rejectionReason
		.split(',')
		.map((reason) => reason as allRejectionKeyType);
	return reasons.map((reason) => allRejectionReasons[reason]);
};

const commonStatuses = ['pending', 'approved', 'rejected'] as const;
const questionOnlyStatuses = ['pending-wrong-politician', 'answered'] as const;
export const questionStatuses = [...commonStatuses, ...questionOnlyStatuses] as const;
export type QuestionStatus = typeof questionStatuses[number];
export const pendingQuestionStatuses = ['pending', 'pending-wrong-politician'] as const;
export type PendingQuestionStatus = Extract<QuestionStatus, 'pending' | 'pending-wrong-politician'>;

const answerOnlyStatuses = ['update-asker'] as const;
export const answerStatuses = [...commonStatuses, ...answerOnlyStatuses] as const;
export type AnswerStatus = typeof answerStatuses[number];

export type questionStatusPillsType = typeof commonStatuses[number] | typeof questionOnlyStatuses[number] | typeof answerOnlyStatuses[number] | 'unverified';

export const redactionInfo = (searchTexts: string[], replaceTexts: string[]) => {
	const info = [];
	for (const [index, searchText] of searchTexts.entries()) {
		const replaceText = replaceTexts[index];
		info.push(`"${searchText}" → "${replaceText}"`);
	}

	return info.join(' , ');
};

export const inboxIgnoreReasons = [
	'ignored',
	'ignored_dkim_failure',
	'ignored_question_not_approved',
	'ignored_question_already_answered'
] as const;
const inboxOtherReasons = ['received', 'processed', 'failed'] as const;
export const inboxStatuses = [...inboxIgnoreReasons, ...inboxOtherReasons];
export type InboxIgnoreReason = (typeof inboxIgnoreReasons)[number];
export type InboxStatus = (typeof inboxStatuses)[number];

export const inboxStatusTitles = (extended?: boolean) => {
	return {
		received: 'Onafgehandelde e-mail',
		processed: 'Verwerkte e-mail',
		ignored: 'Genegeerde e-mail',
		ignored_dkim_failure: `Genegeerde e-mail${extended ? ' (dkim)' : ''}`,
		ignored_question_not_approved: `Genegeerde e-mail${extended ? ' (afgewezen)' : ''}`,
		ignored_question_already_answered: `Genegeerde e-mail${extended ? ' (al beantwoord)' : ''}`,
		failed: 'Mislukte e-mail'
	} satisfies Record<InboxStatus, string>;
}

export type ModerationSearchQuery = {
	inboxStatusSelect?: InboxStatus | null;
	archiveStatusSelect?: questionStatusPillsType | null | '';
	questionsStatusSelect?: PendingQuestionStatus | null | '';
};

const moderationSearchSchema = z.object({
	inboxStatusSelect: z.enum(inboxStatuses).nullable().catch(null),
	archiveStatusSelect: z.enum([...questionStatuses, '']).nullable().catch(null),
	questionsStatusSelect: z.enum([...pendingQuestionStatuses, '']).nullable().catch(null)
});

export function parseModerationSearch(url: URL) {
	const parsed = moderationSearchSchema.parse({
		inboxStatusSelect: url.searchParams.get('inboxStatusSelect'),
		archiveStatusSelect: url.searchParams.get('archiveStatusSelect'),
		questionsStatusSelect: url.searchParams.get('questionsStatusSelect')
	});

	return {
		inboxStatusSelect: parsed.inboxStatusSelect,
		archiveStatusSelect: parsed.archiveStatusSelect,
		questionsStatusSelect: parsed.questionsStatusSelect
	} satisfies ModerationSearchQuery;
}
