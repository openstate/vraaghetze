import { beforeEach, describe, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '$lib/server/db';
import * as reminders from './reminders';
import { createPolitician, createUser } from '$lib/test-utils';
import { between, createAnswer, createQuestion, overdueDateAsker, unitTestBeforeEach } from '$e2e/test-utils';
import {
	SEND_POLITICIAN_REMINDER_AFTER_DAYS,
	DAY_MS,
	SEND_POLITICIAN_REMINDER_AFTER,
	SEND_ASKER_REMINDER_AFTER,
	SEND_ASKER_REMINDER_AFTER_DAYS
} from '$lib/general';
import { moderateQuestion } from './moderation';
import type { PoliticianType } from './politicians';

beforeEach(async () => {
	await unitTestBeforeEach();
});


function createdAtRecent() {
	const ms = between(
		(SEND_POLITICIAN_REMINDER_AFTER_DAYS - 10) * DAY_MS,
		(SEND_POLITICIAN_REMINDER_AFTER_DAYS - 5) * DAY_MS
	);
	return new Date(new Date().getTime() - ms);
}

function createdAtOverdue() {
	const ms = between(
		(SEND_POLITICIAN_REMINDER_AFTER_DAYS + 1) * DAY_MS,
		(SEND_POLITICIAN_REMINDER_AFTER_DAYS + 10) * DAY_MS
	);
	return new Date(new Date().getTime() - ms);
}

type CreateType = {
	asker: typeof schema.user.$inferInsert;
	politicianUser: typeof schema.user.$inferInsert;
	moderator?: typeof schema.user.$inferInsert;
	overdue?: boolean;
};

async function insertQuestion(
	asker: typeof schema.user.$inferInsert,
	politician: typeof schema.user.$inferInsert,
	overrides: Partial<typeof schema.question.$inferInsert> = {}
) {
	return await createQuestion(asker, politician, { status: 'approved', ...overrides });
}

async function insertQuestionAndModerationAction(
	asker: typeof schema.user.$inferInsert,
	politician: typeof schema.user.$inferInsert,
	moderator: typeof schema.user.$inferInsert,
	overrides: Partial<typeof schema.question.$inferInsert> = {},
	moderationActionOverrides: Partial<typeof schema.moderationAction.$inferInsert> = {}
) {
	const question = await createQuestion(asker, politician, { status: 'approved', ...overrides });

	const { moderationAction } = await moderateQuestion({
		questionId: question.id,
		moderatorId: moderator.id,
		action: question.status === 'answered' ? 'approved' : question.status,
		sendMail: false
	});

	if (moderationAction) {
		await db.update(schema.moderationAction)
			.set({createdAt: moderationActionOverrides.createdAt})
			.where(eq(schema.moderationAction.id, moderationAction.id));
	}

	return { question, moderationAction };
}

// To create the question and moderationAction for action 'pending-wrong-politician', re-use moderateQuestion
async function insertQuestionAndModerationActionWrongPolitician(
	asker: typeof schema.user.$inferInsert,
	politician: typeof schema.user.$inferInsert,
	proposedPolitician: Pick<PoliticianType, 'name' | 'slug'>,
	moderator: typeof schema.user.$inferInsert,
	overrides: Partial<typeof schema.question.$inferInsert> = {}
) {
	const question = await createQuestion(asker, politician, { status: 'approved', ...overrides });

	const { moderationAction } = await moderateQuestion({
		questionId: question.id,
		moderatorId: moderator.id,
		action: 'pending-wrong-politician',
		proposedPolitician: proposedPolitician,
		sendMail: false
	});

	if (overrides.askerRemindedAt) { // This is set to null inside moderateQuestion
		await db.update(schema.question).set({ askerRemindedAt: overrides.askerRemindedAt}).where(eq(schema.question.id, question.id));
	}

	return { question, moderationAction };
}

const createQuestionUnverified = async (options: CreateType) => {
	const createdAt = options.overdue ? createdAtOverdue() : createdAtRecent();
	await insertQuestion(options.asker, options.politicianUser, {
		status: 'pending',
		createdAt: createdAt,
		referenceDate: createdAt,
		verifiedAt: null
	});
};

const createQuestionPending = async (options: CreateType) => {
	const createdAt = options.overdue ? createdAtOverdue() : createdAtRecent();
	await insertQuestion(options.asker, options.politicianUser, {
		status: 'pending',
		createdAt: createdAt,
		referenceDate: createdAt
	});
};

type CreateTypeProposed = {
	asker: typeof schema.user.$inferInsert;
	politicianUser: typeof schema.user.$inferInsert;
	proposedPoliticianUser: typeof schema.user.$inferInsert;
	proposedPolitician: typeof schema.politician.$inferInsert;
	moderator?: typeof schema.user.$inferInsert;
	overdue?: boolean;
	askerRemindedAt?: Date;
	createdAtQuestion?: Date;
	createdAtAction?: Date;
};

const createQuestionPendingWrongPoliticianShortcut = async (options: CreateTypeProposed) => {
	const createdAt = options.overdue ? createdAtOverdue() : createdAtRecent();
	options.createdAtQuestion = createdAt;
	options.createdAtAction = createdAt;
	return createQuestionPendingWrongPolitician(options);
};

export const createQuestionPendingWrongPolitician = async (options: CreateTypeProposed) => {
	const { question, moderationAction } = await insertQuestionAndModerationActionWrongPolitician(
		options.asker,
		options.politicianUser,
		{ ...options.proposedPolitician, ...options.proposedPoliticianUser },
		options.moderator!,
		{ status: 'pending-wrong-politician', createdAt: options.createdAtQuestion, referenceDate: options.createdAtQuestion, askerRemindedAt: options.askerRemindedAt }
	);

	if (moderationAction && options.createdAtAction) {
		await db.update(schema.moderationAction)
			.set({createdAt: options.createdAtAction})
			.where(eq(schema.moderationAction.id, moderationAction.id));
	}

	return question;
};

const createQuestionAnswerPending = async (options: CreateType) => {
	const { question } = await createQuestionApproved(options);
	await createAnswer(question, options.politicianUser.email);
};

const createQuestionAnswerRejected = async (options: CreateType) => {
	const { question } = await createQuestionApproved(options);
	await createAnswer(question, options.politicianUser.email, { status: 'rejected' });
};

const createQuestionAnswerUpdateAsker = async (options: CreateType) => {
	const { question } = await createQuestionApproved(options);
	await createAnswer(question, options.politicianUser.email, { status: 'update-asker' });
};

const createQuestionAnswerRejectedAndPending = async (options: CreateType) => {
	const { question } = await createQuestionApproved(options);
	await createAnswer(question, options.politicianUser.email, { status: 'rejected' });
	await createAnswer(question, options.politicianUser.email);
};

const createQuestionAnswerUpdateAskerAndPending = async (options: CreateType) => {
	const { question } = await createQuestionApproved(options);
	await createAnswer(question, options.politicianUser.email, { status: 'update-asker' });
	await createAnswer(question, options.politicianUser.email);
};

const createQuestionAnswered = async (options: CreateType) => {
	const createdAt = options.overdue ? createdAtOverdue() : createdAtRecent();
	await insertQuestionAndModerationAction(
		options.asker,
		options.politicianUser,
		options.moderator!,
		{ status: 'answered', createdAt: createdAt, referenceDate: createdAt },
		{ createdAt: createdAt }
	);
};

export const createQuestionApproved = async (options: CreateType) => {
	const createdAt = options.overdue ? createdAtOverdue() : createdAtRecent();
	const result = await insertQuestionAndModerationAction(
		options.asker,
		options.politicianUser,
		options.moderator!,
		{ createdAt: createdAt, referenceDate: createdAt },
		{ createdAt: createdAt }
	);

	return result;
};

const createQuestionAlreadyReminded = async (options: CreateType) => {
	const { question } = await createQuestionApproved(options);
	await db
		.update(schema.question)
		.set({ remindedAt: new Date() })
		.where(eq(schema.question.id, question.id));
};


describe('reminder stats', () => {
	test('return the correct numbers for reminders', async () => {
		const EXPECTED_N_NOT_ANSWERED = 33;
		const EXPECTED_N_OVERDUE = 23;
		const EXPECTED_N_TO_REMIND = 9;
		const EXPECTED_N_NO_REMINDER = 10;
		const EXPECTED_N_ALREADY_REMINDED = 2;
		const EXPECTED_N_UNVERIFIED = 2;
		const reminderDate = new Date(Date.now() - SEND_POLITICIAN_REMINDER_AFTER);

		const { politicianUser } = await createPolitician();
		const { politicianUser: proposedPoliticianUser, politician: proposedPolitician } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const moderator = await createUser('Mo Moderator');
		// NA = counted in nNotAnswered
		// O  = counted in nOverdue
		// R  = counted in nToRemind
		// NR = counted in nOverdueNoReminder
		// AR = counted in nAlreadyReminded
		// U  = counted in nUnverified

		await createQuestionUnverified({ asker, politicianUser, overdue: false }); // NA
		await createQuestionUnverified({ asker, politicianUser, overdue: true }); // NA, O, U
		await createQuestionUnverified({ asker, politicianUser, overdue: true }); // NA, O, U

		await createQuestionPending({ asker, politicianUser, overdue: false }); // NA
		await createQuestionPending({ asker, politicianUser, overdue: true }); // NA, O, NR
		await createQuestionPending({ asker, politicianUser, overdue: true }); // NA, O, NR

		await createQuestionPendingWrongPoliticianShortcut({
			asker,
			politicianUser,
			proposedPoliticianUser,
			proposedPolitician,
			moderator,
			overdue: false
		}); // NA
		await createQuestionPendingWrongPoliticianShortcut({
			asker,
			politicianUser,
			proposedPoliticianUser,
			proposedPolitician,
			moderator,
			overdue: true
		}); // NA, O, NR
		await createQuestionPendingWrongPoliticianShortcut({
			asker,
			politicianUser,
			proposedPoliticianUser,
			proposedPolitician,
			moderator,
			overdue: true
		}); // NA, O, NR

		await createQuestionAnswerPending({ asker, politicianUser, moderator, overdue: false }); // NA
		await createQuestionAnswerPending({ asker, politicianUser, moderator, overdue: true }); // NA, O, NR
		await createQuestionAnswerPending({ asker, politicianUser, moderator, overdue: true }); // NA, O, NR

		await createQuestionAnswerRejected({ asker, politicianUser, moderator, overdue: false }); // NA
		await createQuestionAnswerRejected({ asker, politicianUser, moderator, overdue: true }); // NA, O, R
		await createQuestionAnswerRejected({ asker, politicianUser, moderator, overdue: true }); // NA, O, R

		await createQuestionAnswerUpdateAsker({ asker, politicianUser, moderator, overdue: false }); // NA
		await createQuestionAnswerUpdateAsker({ asker, politicianUser, moderator, overdue: true }); // NA, O, R
		await createQuestionAnswerUpdateAsker({ asker, politicianUser, moderator, overdue: true }); // NA, O, R

		await createQuestionAnswerRejectedAndPending({
			asker,
			politicianUser,
			moderator,
			overdue: false
		}); // NA
		await createQuestionAnswerRejectedAndPending({
			asker,
			politicianUser,
			moderator,
			overdue: true
		}); // NA, O, NR
		await createQuestionAnswerRejectedAndPending({
			asker,
			politicianUser,
			moderator,
			overdue: true
		}); // NA, O, NR

		await createQuestionAnswerUpdateAskerAndPending({
			asker,
			politicianUser,
			moderator,
			overdue: false
		}); // NA
		await createQuestionAnswerUpdateAskerAndPending({
			asker,
			politicianUser,
			moderator,
			overdue: true
		}); // NA, O, NR
		await createQuestionAnswerUpdateAskerAndPending({
			asker,
			politicianUser,
			moderator,
			overdue: true
		}); // NA, O, NR

		await createQuestionAnswered({ asker, politicianUser, moderator, overdue: false }); // -
		await createQuestionAnswered({ asker, politicianUser, moderator, overdue: true }); // -
		await createQuestionAnswered({ asker, politicianUser, moderator, overdue: true }); // -

		await createQuestionApproved({ asker, politicianUser, moderator, overdue: false }); // NA
		await createQuestionApproved({ asker, politicianUser, moderator, overdue: false }); // NA

		await createQuestionApproved({ asker, politicianUser, moderator, overdue: true }); // NA, O, R
		await createQuestionApproved({ asker, politicianUser, moderator, overdue: true }); // NA, O, R
		await createQuestionApproved({ asker, politicianUser, moderator, overdue: true }); // NA, O, R
		await createQuestionApproved({ asker, politicianUser, moderator, overdue: true }); // NA, O, R
		await createQuestionApproved({ asker, politicianUser, moderator, overdue: true }); // NA, O, R

		await createQuestionAlreadyReminded({ asker, politicianUser, moderator, overdue: true }); // NA, O, AR
		await createQuestionAlreadyReminded({ asker, politicianUser, moderator, overdue: true }); // NA, O, AR

		const stats = await reminders.reminderStats(reminderDate);
		expect(stats.nNotAnswered).toBe(EXPECTED_N_NOT_ANSWERED);
		expect(stats.nOverdue).toBe(EXPECTED_N_OVERDUE);
		expect(stats.nToRemind).toBe(EXPECTED_N_TO_REMIND);
		expect(stats.nOverdueNoReminder).toBe(EXPECTED_N_NO_REMINDER);
		expect(stats.nAlreadyReminded).toBe(EXPECTED_N_ALREADY_REMINDED);
		expect(stats.nUnverified).toBe(EXPECTED_N_UNVERIFIED);

		expect((await reminders.remindersNotAnswered()).length).toBe(EXPECTED_N_NOT_ANSWERED);
		expect((await reminders.remindersOverdue(reminderDate)).length).toBe(EXPECTED_N_OVERDUE);
		expect((await reminders.remindersToPoliticians(reminderDate)).length).toBe(
			EXPECTED_N_TO_REMIND
		);
		expect((await reminders.remindersOverdueNoReminder(reminderDate)).length).toBe(
			EXPECTED_N_NO_REMINDER
		);
		expect((await reminders.remindersAlreadyReminded(reminderDate)).length).toBe(
			EXPECTED_N_ALREADY_REMINDED
		);
		expect((await reminders.remindersUnverified(reminderDate)).length).toBe(EXPECTED_N_UNVERIFIED);
	});
});


describe('reminders to askers', () => {
	function recentDateAsker() {
		const ms = between(
			(SEND_ASKER_REMINDER_AFTER_DAYS - 10) * DAY_MS,
			(SEND_ASKER_REMINDER_AFTER_DAYS - 5) * DAY_MS
		);
		return new Date(new Date().getTime() - ms);
	}

	const reminderDate = () => {
		return new Date(Date.now() - SEND_ASKER_REMINDER_AFTER);
	}

	test('returns question if not reminded yet and overdue', async () => {
		const { politicianUser } = await createPolitician();
		const { politicianUser: proposedPoliticianUser, politician: proposedPolitician } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const moderator = await createUser('Mo Moderator');
		const overdueDate = overdueDateAsker();

		const question = await createQuestionPendingWrongPolitician({
			asker,
			politicianUser,
			proposedPoliticianUser,
			proposedPolitician,
			moderator,
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});

		const questions = await reminders.remindersToAskers(reminderDate());
		expect(questions).toMatchObject([{ id: question.id }]);
	});

	test('does not return question if not reminded yet and not overdue', async () => {
		const { politicianUser } = await createPolitician();
		const { politicianUser: proposedPoliticianUser, politician: proposedPolitician } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const moderator = await createUser('Mo Moderator');

		await createQuestionPendingWrongPolitician({
			asker,
			politicianUser,
			proposedPoliticianUser,
			proposedPolitician,
			moderator,
			createdAtQuestion: overdueDateAsker(),
			createdAtAction: recentDateAsker()
		});

		const questions = await reminders.remindersToAskers(reminderDate());
		expect(questions).toMatchObject([]);
	});

	test('does not return question if overdue but already reminded', async () => {
		const { politicianUser } = await createPolitician();
		const { politicianUser: proposedPoliticianUser, politician: proposedPolitician } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const moderator = await createUser('Mo Moderator');
		const overdueDate = overdueDateAsker();

		await createQuestionPendingWrongPolitician({
			asker,
			politicianUser,
			proposedPoliticianUser,
			proposedPolitician,
			moderator,
			askerRemindedAt: recentDateAsker(),
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});

		const questions = await reminders.remindersToAskers(reminderDate());
		expect(questions).toMatchObject([]);
	});

	test('does not return question if multiple moderation actions and latest is not overdue', async () => {
		// There is an overdue pending-wrong-politician moderation action
		// There is a later not-overdue pending-wrong-politician moderation action
		const { politicianUser } = await createPolitician();
		const { politicianUser: proposedPoliticianUser, politician: proposedPolitician } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const moderator = await createUser('Mo Moderator');
		const overdueDate = overdueDateAsker();

		const question = await createQuestionPendingWrongPolitician({
			asker,
			politicianUser,
			proposedPoliticianUser,
			proposedPolitician,
			moderator,
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});

		// Create a more recent moderationAction
		await db
			.insert(schema.moderationAction)
			.values({
				id: crypto.randomUUID(),
				questionId: question.id,
				moderatorId: moderator.id,
				action: 'pending-wrong-politician'
			});

		const questions = await reminders.remindersToAskers(reminderDate());
		expect(questions).toMatchObject([]);
	});
});
