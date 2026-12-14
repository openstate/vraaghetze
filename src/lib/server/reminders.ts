import {
	count,
	sql,
	eq,
	gt,
	ne,
	desc,
	and,
	lt,
	inArray,
	countDistinct,
	isNull,
	or,
	isNotNull,
	notExists
} from 'drizzle-orm';
import { type PgSelect } from 'drizzle-orm/pg-core';
import { db, schema, type Transaction } from './db';
import type { ListQuestionType } from './moderation';
import { newerAnswer, newerModerationAction, pendingAnswer, politicianUser } from './general';

export type ReminderStats =
	| 'nNotAnswered'
	| 'nOverdue'
	| 'nToRemind'
	| 'nOverdueNoReminder'
	| 'nAlreadyReminded'
	| 'nUnverified';

export const reminderStats = async (reminderDate: Date): Promise<Record<ReminderStats, number>> => {
	// Total not answered
	const nNotAnswered = await reminderStatNotAnswered();

	// Number of questions overdue
	const nOverdue = await reminderStatOverdue(reminderDate);

	const nToRemind = await reminderStatToRemind(reminderDate);

	const nOverdueNoReminder = await reminderStatOverdueNoReminder(reminderDate);

	const nAlreadyReminded = await reminderStatAlreadyReminded(reminderDate);

	const nUnverified = await reminderStatUnverified(reminderDate);

	return {
		nNotAnswered,
		nOverdue,
		nToRemind,
		nOverdueNoReminder,
		nAlreadyReminded,
		nUnverified
	};
};

const latestAnswerModeratorView = and(
	eq(schema.answer.questionId, schema.question.id),
	notExists(
		db
			.select({ newer: sql`1` })
			.from(newerAnswer)
			.where(
				and(
					eq(newerAnswer.questionId, schema.question.id),
					gt(newerAnswer.createdAt, schema.answer.createdAt)
				)
			)
	)
);

const latestPendingWrongPoliticianAction = and(
	eq(schema.moderationAction.questionId, schema.question.id),
	eq(schema.moderationAction.action, 'pending-wrong-politician'),
	notExists(
		db
			.select({ newer: sql`1` })
			.from(newerModerationAction)
			.where(
				and(
					eq(newerModerationAction.questionId, schema.question.id),
					eq(newerModerationAction.action, 'pending-wrong-politician'),
					gt(newerModerationAction.createdAt, schema.moderationAction.createdAt)
				)
			)
	)
);

const questionStatFields = {
	id: schema.question.id,
	title: schema.question.title,
	body: schema.question.body,
	slug: schema.question.slug,
	status: schema.question.status,
	authorName: schema.user.name,
	politicianName: politicianUser.name,
	politicianSlug: schema.politician.slug,
	createdAt: schema.question.createdAt,
	answeredAt: schema.answer.createdAt,
	remindedAt: schema.question.remindedAt,
	answerStatus: schema.answer.status,
	moderatorName: sql<null>`null`,
	moderatedAt: sql<null>`null`,
	rejectionReason: sql<null>`null`,
	note: sql<null>`null`,
	verifiedAt: schema.question.verifiedAt
} as const;

const remindersNotAnsweredFilter = async <T extends PgSelect>(q: T) => {
	const result = await q
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.leftJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
		.leftJoin(schema.answer, latestAnswerModeratorView)
		.where(ne(schema.question.status, 'answered'));

	return result;
};

const reminderStatNotAnswered = async () => {
	const [{ nTotal: nNotAnswered }] = await remindersNotAnsweredFilter(
		db.select({ nTotal: count() }).from(schema.question).$dynamic()
	);

	return nNotAnswered;
};

export const remindersNotAnswered = async () => {
	const questions: ListQuestionType[] = await remindersNotAnsweredFilter(
		db
			.selectDistinct(questionStatFields)
			.from(schema.question)
			.orderBy(desc(schema.question.createdAt))
			.$dynamic()
	);

	return questions;
};

const remindersOverdueFilter1 = async <T extends PgSelect>(q: T, reminderDate: Date) => {
	const result = await q
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.leftJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
		.leftJoin(schema.answer, latestAnswerModeratorView)
		.where(
			and(eq(schema.question.status, 'approved'), lt(schema.question.referenceDate, reminderDate))
		);

	return result;
};

const remindersOverdueFilter2 = async <T extends PgSelect>(q: T, reminderDate: Date) => {
	const result = await q
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.leftJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
		.leftJoin(schema.answer, latestAnswerModeratorView)
		.where(
			and(
				inArray(schema.question.status, ['pending', 'pending-wrong-politician']),
				lt(schema.question.referenceDate, reminderDate)
			)
		);

	return result;
};

const reminderStatOverdue = async (reminderDate: Date) => {
	const [{ nTotal: nOverdue1 }] = await remindersOverdueFilter1(
		db
			.select({ nTotal: countDistinct(schema.question.id) })
			.from(schema.question)
			.$dynamic(),
		reminderDate
	);

	const [{ nTotal: nOverdue2 }] = await remindersOverdueFilter2(
		db
			.select({ nTotal: countDistinct(schema.question.id) })
			.from(schema.question)
			.$dynamic(),
		reminderDate
	);

	return nOverdue1 + nOverdue2;
};

export const remindersOverdue = async (reminderDate: Date) => {
	const questions1: ListQuestionType[] = await remindersOverdueFilter1(
		db
			.selectDistinct(questionStatFields)
			.from(schema.question)
			.orderBy(desc(schema.question.createdAt))
			.$dynamic(),
		reminderDate
	);

	const questions2: ListQuestionType[] = await remindersOverdueFilter2(
		db
			.selectDistinct(questionStatFields)
			.from(schema.question)
			.orderBy(desc(schema.question.createdAt))
			.$dynamic(),
		reminderDate
	);

	const questions = questions1.concat(questions2);
	questions.sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));

	return questions;
};

const remindersToPoliticiansFilter = async <T extends PgSelect>(q: T, reminderDate: Date) => {
	// All approved and overdue questions, except:
	// 	- with an non-rejected answer
	const pendingAnswerQuery = db
		.select({ id: pendingAnswer.id })
		.from(pendingAnswer)
		.where(
			and(
				eq(pendingAnswer.status, 'pending'),
				eq(pendingAnswer.questionId, schema.answer.questionId)
			)
		);

	const result = await q
		.leftJoin(schema.answer, latestAnswerModeratorView)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.leftJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
		.where(
			and(
				eq(schema.question.status, 'approved'),
				isNull(schema.question.remindedAt),
				lt(schema.question.referenceDate, reminderDate),
				notExists(pendingAnswerQuery)
			)
		);

	return result;
};

const reminderStatToRemind = async (reminderDate: Date) => {
	const [{ nTotal: nToRemind }] = await remindersToPoliticiansFilter(
		db
			.select({ nTotal: countDistinct(schema.question.id) })
			.from(schema.question)
			.$dynamic(),
		reminderDate
	);

	return nToRemind;
};

export const remindersToPoliticians = async (reminderDate: Date) => {
	const questions: ListQuestionType[] = await remindersToPoliticiansFilter(
		db
			.selectDistinct(questionStatFields) // TODO: may select questions multiple times due to fields from other tables in questionStatFields
			.from(schema.question)
			.orderBy(desc(schema.question.createdAt))
			.$dynamic(),
		reminderDate
	);

	return questions;
};

const remindersOverdueNoReminderFilter1 = async <T extends PgSelect>(q: T, reminderDate: Date) => {
	// Approved questions with an answer with status pending
	const result = await q
		.leftJoin(
			schema.answer,
			and(eq(schema.answer.questionId, schema.question.id), eq(schema.answer.status, 'pending'))
		)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.leftJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
		.where(
			and(
				eq(schema.question.status, 'approved'),
				isNull(schema.question.remindedAt),
				lt(schema.question.referenceDate, reminderDate),
				or(isNotNull(schema.answer.id), isNotNull(schema.question.remindedAt))
			)
		);

	return result;
};
const remindersOverdueNoReminderFilter2 = async <T extends PgSelect>(q: T, reminderDate: Date) => {
	const result = await q
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.leftJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
		.leftJoin(schema.answer, latestAnswerModeratorView)
		.where(
			and(
				inArray(schema.question.status, ['pending', 'pending-wrong-politician']),
				isNull(schema.question.remindedAt),
				isNotNull(schema.question.verifiedAt),
				lt(schema.question.referenceDate, reminderDate)
			)
		);

	return result;
};
const reminderStatOverdueNoReminder = async (reminderDate: Date) => {
	const [{ nTotal: nOverdueNoReminder1 }] = await remindersOverdueNoReminderFilter1(
		db
			.select({ nTotal: countDistinct(schema.question.id) })
			.from(schema.question)
			.$dynamic(),
		reminderDate
	);

	const [{ nTotal: nOverdueNoReminder2 }] = await remindersOverdueNoReminderFilter2(
		db.select({ nTotal: count() }).from(schema.question).$dynamic(),
		reminderDate
	);

	return nOverdueNoReminder1 + nOverdueNoReminder2;
};

export const remindersOverdueNoReminder = async (reminderDate: Date) => {
	const questions1: ListQuestionType[] = await remindersOverdueNoReminderFilter1(
		db
			.selectDistinct(questionStatFields)
			.from(schema.question)
			.orderBy(desc(schema.question.createdAt))
			.$dynamic(),
		reminderDate
	);

	const questions2: ListQuestionType[] = await remindersOverdueNoReminderFilter2(
		db
			.selectDistinct(questionStatFields)
			.from(schema.question)
			.orderBy(desc(schema.question.createdAt))
			.$dynamic(),
		reminderDate
	);

	const questions = questions1.concat(questions2);
	questions.sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));

	return questions;
};

const remindersAlreadyRemindedFilter = async <T extends PgSelect>(q: T, reminderDate: Date) => {
	// All questions for which a reminder has been sent
	const result = await q
		.leftJoin(schema.answer, latestAnswerModeratorView)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.leftJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
		.where(
			and(
				eq(schema.question.status, 'approved'),
				isNotNull(schema.question.remindedAt),
				lt(schema.question.referenceDate, reminderDate)
			)
		);

	return result;
};

const reminderStatAlreadyReminded = async (reminderDate: Date) => {
	const [{ nTotal: nAlreadyReminded }] = await remindersAlreadyRemindedFilter(
		db
			.select({ nTotal: countDistinct(schema.question.id) })
			.from(schema.question)
			.$dynamic(),
		reminderDate
	);

	return nAlreadyReminded;
};

export const remindersAlreadyReminded = async (reminderDate: Date) => {
	const questions: ListQuestionType[] = await remindersAlreadyRemindedFilter(
		db
			.selectDistinct(questionStatFields)
			.from(schema.question)
			.orderBy(desc(schema.question.createdAt))
			.$dynamic(),
		reminderDate
	);

	return questions;
};

const remindersUnverifiedFilter = async <T extends PgSelect>(q: T, reminderDate: Date) => {
	// All questions for which a reminder has been sent
	const result = await q
		.leftJoin(schema.answer, latestAnswerModeratorView)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.leftJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
		.where(
			and(
				isNull(schema.question.verifiedAt),
				isNull(schema.question.remindedAt),
				lt(schema.question.referenceDate, reminderDate)
			)
		);

	return result;
};

const reminderStatUnverified = async (reminderDate: Date) => {
	const [{ nTotal: nUnverified }] = await remindersUnverifiedFilter(
		db
			.select({ nTotal: countDistinct(schema.question.id) })
			.from(schema.question)
			.$dynamic(),
		reminderDate
	);

	return nUnverified;
};

export const remindersUnverified = async (reminderDate: Date) => {
	const questions: ListQuestionType[] = await remindersUnverifiedFilter(
		db
			.selectDistinct(questionStatFields)
			.from(schema.question)
			.orderBy(desc(schema.question.createdAt))
			.$dynamic(),
		reminderDate
	);

	return questions;
};

export const setRemindedAt = async (tx: Transaction, questionId: string) => {
	await tx
		.update(schema.question)
		.set({ remindedAt: new Date() })
		.where(eq(schema.question.id, questionId));
};

export const setAskerRemindedAt = async (tx: Transaction, questionId: string) => {
	await tx
		.update(schema.question)
		.set({ askerRemindedAt: new Date() })
		.where(eq(schema.question.id, questionId));
};

export const remindersToAskers = async(reminderDate: Date) => {
	const questions = await db
		.select({
			id: schema.question.id,
			userId: schema.question.userId,
			assigneeId: schema.question.assigneeId,
			assigneeSlug: schema.politician.slug,
			slug: schema.question.slug,
			title: schema.question.title,
			askerRemindedAt: schema.question.askerRemindedAt
		})
		.from(schema.question)
		.innerJoin(schema.moderationAction, latestPendingWrongPoliticianAction)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
		.where(
			and(
				eq(schema.question.status, 'pending-wrong-politician'),
				isNull(schema.question.askerRemindedAt),
				lt(schema.moderationAction.createdAt, reminderDate)
			)
		);

	return questions;
};
