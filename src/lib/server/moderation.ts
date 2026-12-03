import { z } from 'zod';
import {
	and,
	asc,
	count,
	desc,
	eq,
	gt,
	isNotNull,
	isNull,
	ne,
	notExists,
	sql,
	inArray,
	SQL,
	getTableColumns
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { error } from '@sveltejs/kit';
import { db, schema, type Transaction } from '$lib/server/db';
import {
	enqueueAnswerMail,
	enqueueApprovalMails,
	enqueueFollowerMails,
	enqueueUpdateAskerMail,
	enqueueProposedPoliticianMail,
	enqueueRejectionMail,
	enqueueQuestionNotificationMail
} from '$lib/server/email/templates';
import {
	getEmailToken,
	getQuestion,
	getQuestionBySlug,
	getStatus,
	newerAnswer,
	updatePolitician,
	type QuestionType
} from '$lib/server/questions';
import { hasPermission } from '$lib/permissions';
import type { Pagination } from '$lib/pagination';
import type {
	MetaType,
	ModerationAction,
	ModerationActionDetailsType,
	OutboxKind,
	OutboxStatus
} from './db/app.schema';
import { getPolitician, bySlug, type PoliticianType } from './politicians';
import { validateForm } from './utils/forms';
import { getBasicUserInfoById, type UserType } from './auth';
import { jsonCodec } from './utils/zod';
import type { AnswerStatus, InboxStatus, QuestionStatus } from '$lib/moderation';

const politicianUser = alias(schema.user, 'politicianUser');
const moderatorUser = alias(schema.user, 'moderatorUser');

const AUTOMATIC_REJECTION_NOTE =
	'Automatisch genegeerd omdat een ander antwoord op deze vraag is goedgekeurd.';

// a question can have several answers, so join only the newest one. unlike the version in
// questions.ts, moderation sees every status
const latestAnswer = and(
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

// require user to have the "moderate" permission, otherwise returns 403 page
export function authorizeModerator(user: App.Locals['user']) {
	if (!hasPermission(user, { question: ['moderate'] })) error(403, 'Geen toegang');
}

// require user to have the "admin" permission, otherwise returns 403 page
export function authorizeAdmin(user: App.Locals['user']) {
	if (!hasPermission(user, { user: ['create'] })) error(403, 'Geen toegang');
}

export type ListQuestionQueueType = {
	id: string;
	slug: string;
	title: string;
	body: string;
	status: QuestionStatus;
	createdAt: Date;
	authorName: string;
	politicianName: string;
	politicianSlug: string;
	fraction: string | null;
	fractionName: string | null;
};

// only verified questions enter the queue; unverified ones get their own list with a
// manual-verify action in a later phase
export async function listQuestionQueue() {
	const rows = await db
		.select({
			question: {
				id: schema.question.id,
				slug: schema.question.slug,
				title: schema.question.title,
				body: schema.question.body,
				status: schema.question.status,
				createdAt: schema.question.createdAt,
				authorName: schema.user.name,
				politicianName: politicianUser.name,
				politicianSlug: schema.politician.slug,
				fraction: schema.fraction.abbreviation,
				fractionName: schema.fraction.name
			},
			moderationAction: {
				...getTableColumns(schema.moderationAction),
				moderatorName: moderatorUser.name
			}
		})
		.from(schema.question)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.innerJoin(schema.politician, eq(schema.question.assigneeId, schema.politician.userId))
		.leftJoin(schema.fraction, eq(schema.question.assigneeFractionId, schema.fraction.id))
		.leftJoin(schema.moderationAction, eq(schema.question.id, schema.moderationAction.questionId))
		.leftJoin(moderatorUser, eq(schema.moderationAction.moderatorId, moderatorUser.id))
		.where(
			and(
				inArray(schema.question.status, ['pending', 'pending-wrong-politician']),
				isNotNull(schema.question.verifiedAt)
			)
		)
		.orderBy(asc(schema.question.createdAt), asc(schema.moderationAction.createdAt));

	// rows contain question-moderationAction pairs ({question: question, moderationAction: moderationAction}).
	// If a question has multiple moderationActions there are multiple rows with the same question but different moderationAction.
	// The rewrite to results keeps the ordering of both questions and moderationActions intact.
	// TODO
	// 	- extract to method for re-use
	//  - make moderationActions an Array property on question
	const results: {
		question: ListQuestionQueueType;
		moderationActions: ModerationActionDetailsType[];
	}[] = [];
	let questionId = '';
	let index = -1;
	for (const row of rows) {
		const { question, moderationAction } = row;
		if (questionId !== question.id) {
			questionId = question.id;
			index += 1;
			results.push({ question, moderationActions: [] });
		}
		if (moderationAction) {
			results[index].moderationActions.push(moderationAction as ModerationActionDetailsType);
		}
	}

	return results;
}

export type ListAnswerType = {
	id: string;
	body: string;
	createdAt: Date;
	questionTitle: string;
	questionBody: string;
	questionSlug: string;
	questionCreatedAt: Date;
	authorName: string;
	politicianName: string;
	politicianSlug: string;
	fraction: string | null;
	fractionName: string | null;
	sentTo: string;
	receivedFrom: string;
};

// a politician often replies automatically before replying for real, so every answer is
// checked by a moderator, who needs the question to judge whether the reply answers it
export async function listAnswerQueue() {
	const rows = await db
		.select({
			answer: {
				id: schema.answer.id,
				body: schema.answer.body,
				createdAt: schema.answer.createdAt,
				questionTitle: schema.question.title,
				questionBody: schema.question.body,
				questionSlug: schema.question.slug,
				questionCreatedAt: schema.question.createdAt,
				authorName: schema.user.name,
				politicianName: politicianUser.name,
				politicianSlug: schema.politician.slug,
				fraction: schema.fraction.abbreviation,
				fractionName: schema.fraction.name,
				sentTo: schema.user.email,
				receivedFrom: schema.inbox.fromAddress
			},
			moderationAction: schema.moderationAction
		})
		.from(schema.answer)
		.innerJoin(schema.question, eq(schema.answer.questionId, schema.question.id))
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.innerJoin(schema.politician, eq(schema.question.assigneeId, schema.politician.userId))
		.innerJoin(schema.inbox, eq(schema.answer.id, schema.inbox.answerId))
		.leftJoin(schema.fraction, eq(schema.question.assigneeFractionId, schema.fraction.id))
		.leftJoin(schema.moderationAction, eq(schema.answer.id, schema.moderationAction.answerId))
		.where(eq(schema.answer.status, 'pending'))
		.orderBy(asc(schema.answer.createdAt));

	// rows contain answer-moderationAction pairs ({answer: answer, moderationAction: moderationAction}).
	// If an answer has multiple moderationActions there are multiple rows with the same answer but different moderationAction.
	// The rewrite to results keeps the ordering of both answer and moderationActions intact.
	const results: {
		answer: ListAnswerType;
		moderationActions: (typeof schema.moderationAction.$inferSelect)[];
	}[] = [];
	let answerId = '';
	let index = -1;
	for (const row of rows) {
		const { answer, moderationAction } = row;
		if (answerId !== answer.id) {
			answerId = answer.id;
			index += 1;
			results.push({ answer, moderationActions: [] });
		}
		if (moderationAction) {
			results[index].moderationActions.push(moderationAction);
		}
	}

	return results;
}

export async function getAnswerEnriched(answerId: string): Promise<ListAnswerType> {
	const [answer] = await db
		.select({
			id: schema.answer.id,
			body: schema.answer.body,
			createdAt: schema.answer.createdAt,
			questionTitle: schema.question.title,
			questionBody: schema.question.body,
			questionSlug: schema.question.slug,
			questionCreatedAt: schema.question.createdAt,
			authorName: schema.user.name,
			politicianName: politicianUser.name,
			politicianSlug: schema.politician.slug,
			fraction: schema.fraction.abbreviation,
			fractionName: schema.fraction.name,
			sentTo: schema.user.email,
			receivedFrom: schema.inbox.fromAddress

		})
		.from(schema.answer)
		.innerJoin(schema.question, eq(schema.answer.questionId, schema.question.id))
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.innerJoin(schema.politician, eq(schema.question.assigneeId, schema.politician.userId))
		.innerJoin(schema.inbox, eq(schema.answer.id, schema.inbox.answerId))
		.leftJoin(schema.fraction, eq(schema.question.assigneeFractionId, schema.fraction.id))
		.where(and(eq(schema.answer.id, answerId), eq(schema.answer.status, 'pending')));

	return answer;
}

export async function getAnswer(answerId: string) {
	const [answer] = await db.select().from(schema.answer).where(eq(schema.answer.id, answerId));
	return answer;
}

// the sizes behind the tab labels, so a moderator sees what is waiting from any page
export function countQueues() {
	return db.transaction(async (tx) => {
		const [questions] = await tx
			.select({ total: count() })
			.from(schema.question)
			.where(
				and(
					inArray(schema.question.status, ['pending', 'pending-wrong-politician']),
					isNotNull(schema.question.verifiedAt)
				)
			);

		const [answers] = await tx
			.select({ total: count() })
			.from(schema.answer)
			.where(eq(schema.answer.status, 'pending'));

		return { questions: questions.total, answers: answers.total };
	});
}

export type ListQuestionType = {
	id: string;
	title: string;
	body: string;
	slug: string;
	status: QuestionStatus;
	authorName: string;
	politicianName: string;
	politicianSlug: string | null;
	createdAt: Date;
	answeredAt: Date | null;
	remindedAt?: Date | null;
	answerStatus: AnswerStatus | null;
	moderatorName: string | null;
	moderatedAt: Date | null;
	rejectionReason: string | null;
	note: string | null;
	verifiedAt: Date | null;
};

export function listQuestions(
	{ page, perPage }: Pagination,
	statusSelect: QuestionStatus | null | ''
) {
	// TODO this sq does not work
	const sq = db
		.select({
			questionId: schema.moderationAction.questionId,
			moderatorId: schema.moderationAction.moderatorId,
			moderatedAt: schema.moderationAction.createdAt,
			rejectionReason: schema.moderationAction.rejectionReason,
			note: schema.moderationAction.note
		})
		.from(schema.moderationAction)
		.orderBy(desc(schema.moderationAction.createdAt))
		.limit(1)
		.as('sq');

	return db.transaction(async (tx) => {
		const rows: ListQuestionType[] = await tx
			.select({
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
				answerStatus: schema.answer.status,
				moderatorName: moderatorUser.name,
				moderatedAt: sq.moderatedAt,
				rejectionReason: sq.rejectionReason,
				note: sq.note,
				verifiedAt: schema.question.verifiedAt
			})
			.from(schema.question)
			.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
			.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
			.leftJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
			.leftJoin(schema.answer, latestAnswer)
			.leftJoin(sq, eq(sq.questionId, schema.question.id))
			.leftJoin(moderatorUser, eq(sq.moderatorId, moderatorUser.id))
			.where(statusSelect ? eq(schema.question.status, statusSelect) : undefined)
			.orderBy(desc(schema.question.createdAt))
			.limit(perPage)
			.offset((page - 1) * perPage);

		const [{ total }] = await tx.select({ total: count() }).from(schema.question);

		return { rows, total };
	});
}

export type QuestionDetailsType = {
	id: string;
	title: string;
	body: string;
	slug: string;
	status: QuestionStatus;
	authorName: string;
	politicianName: string;
	politicianSlug: string | null;
	createdAt: Date;
	answers: (typeof schema.answer.$inferSelect)[];
	moderationActions: ModerationActionDetailsType[];
	inboxRows: (typeof schema.inbox.$inferSelect)[];
	verifiedAt: Date | null;
	remindedAt: Date | null;
	answeredAt: Date | null;
	answerStatus: AnswerStatus | null;
};

export const getQuestionDetails = async (questionId: string) => {
	const [question] = await db
		.select({
			id: schema.question.id,
			title: schema.question.title,
			body: schema.question.body,
			slug: schema.question.slug,
			status: schema.question.status,
			authorName: schema.user.name,
			politicianName: politicianUser.name,
			politicianSlug: schema.politician.slug,
			createdAt: schema.question.createdAt,
			verifiedAt: schema.question.verifiedAt,
			remindedAt: schema.question.remindedAt,
			answeredAt: schema.answer.createdAt,
			answerStatus: schema.answer.status
		})
		.from(schema.question)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.leftJoin(schema.politician, eq(schema.politician.userId, schema.question.assigneeId))
		.leftJoin(schema.answer, latestAnswer)
		.where(eq(schema.question.id, questionId));

	const moderationActions = await db
		.select({
			...getTableColumns(schema.moderationAction),
			moderatorName: schema.user.name
		})
		.from(schema.moderationAction)
		.leftJoin(schema.user, eq(schema.moderationAction.moderatorId, schema.user.id))
		.where(eq(schema.moderationAction.questionId, questionId))
		.orderBy(desc(schema.moderationAction.createdAt));

	const answers = await db
		.select()
		.from(schema.answer)
		.where(eq(schema.answer.questionId, questionId))
		.orderBy(desc(schema.answer.createdAt));

	const emailToken = await getEmailToken(questionId); // Do not include in question query - should not be exposed

	const inboxRows = await db
		.select()
		.from(schema.inbox)
		.where(
			and(
				eq(schema.inbox.token, emailToken ?? ''),
				eq(schema.inbox.status, 'ignored_different_sender')
			)
		)
		.orderBy(desc(schema.inbox.receivedAt));

	const questionWithDetails = { ...question, moderationActions, answers, inboxRows } as QuestionDetailsType;
	return questionWithDetails;
};

export type ListInboxType = {
	id: string;
	fromAddress: string;
	subject: string | null;
	body: string | null;
	status: InboxStatus;
	reason: string | null;
	receivedAt: Date;
	processedAt: Date | null;
};

export function listInbox({ page, perPage }: Pagination, statusSelect: InboxStatus | null) {
	return db.transaction(async (tx) => {
		const rows: ListInboxType[] = await tx
			.select({
				id: schema.inbox.id,
				fromAddress: schema.inbox.fromAddress,
				subject: schema.inbox.subject,
				body: sql<string | null>`${schema.inbox.payload}->>'text'`,
				status: schema.inbox.status,
				reason: schema.inbox.reason,
				receivedAt: schema.inbox.receivedAt,
				processedAt: schema.inbox.processedAt
			})
			.from(schema.inbox)
			.where(statusSelect ? eq(schema.inbox.status, statusSelect) : undefined)
			.orderBy(desc(schema.inbox.receivedAt))
			.limit(perPage)
			.offset((page - 1) * perPage);

		const [{ total }] = await tx.select({ total: count() }).from(schema.inbox);

		return { rows, total };
	});
}

export async function getInboxMail(id: string) {
	const [mail] = await db.select().from(schema.inbox).where(eq(schema.inbox.id, id)).limit(1);
	return mail;
}

export type ListOutboxType = {
	id: string;
	kind: OutboxKind;
	recipient: string;
	replyTo: string | null;
	subject: string;
	body: string;
	status: OutboxStatus;
	attempts: number;
	lastError: string | null;
	sentAt: Date | null;
	createdAt: Date;
};

export function listOutbox({ page, perPage }: Pagination) {
	return db.transaction(async (tx) => {
		const rows: ListOutboxType[] = await tx
			.select({
				id: schema.outbox.id,
				kind: schema.outbox.kind,
				recipient: schema.outbox.recipient,
				replyTo: schema.outbox.replyTo,
				subject: schema.outbox.subject,
				body: schema.outbox.body,
				status: schema.outbox.status,
				attempts: schema.outbox.attempts,
				lastError: schema.outbox.lastError,
				sentAt: schema.outbox.sentAt,
				createdAt: schema.outbox.createdAt
			})
			.from(schema.outbox)
			.orderBy(desc(schema.outbox.createdAt))
			.limit(perPage)
			.offset((page - 1) * perPage);

		const [{ total }] = await tx.select({ total: count() }).from(schema.outbox);

		return { rows, total };
	});
}

export function actionToStatus(
	action: ModerationAction,
	currentStatus: QuestionStatus
): QuestionStatus {
	if (['pending', 'pending-wrong-politician', 'rejected', 'approved'].includes(action))
		return action as QuestionStatus;

	return currentStatus;
}

type QuestionModeration = {
	questionId: string;
	moderatorId: string;
	action: ModerationAction;
	note?: string;
	proposedPolitician?: PoliticianType;
	rejectionReason?: string;
	meta?: MetaType;
	createdAtOffset?: boolean;
	tx?: Transaction;
};

export async function moderateQuestion(args: QuestionModeration) {
	if (args.tx) {
		return await moderateQuestionImplementation(args);
	} else {
		return await db.transaction(async (tx) => {
			return await moderateQuestionImplementation({ ...args, tx });
		});
	}
}

async function moderateQuestionImplementation({
	questionId,
	moderatorId,
	action,
	note,
	proposedPolitician,
	rejectionReason,
	meta,
	createdAtOffset,
	tx
}: QuestionModeration) {
	// the guard makes double-clicks and concurrent moderators a no-op instead of a
	// double action, and ensures only verified questions are ever approved/rejected
	if (!tx) throw new Error('No transaction to run moderateQuestion in');
	const currentStatus = await getStatus(questionId);
	const questionStatus = actionToStatus(action, currentStatus);
	const [question] = await tx
		.update(schema.question)
		.set(
			action === 'approved'
				? { status: questionStatus, emailToken: crypto.randomUUID(), referenceDate: new Date() }
				: { status: questionStatus }
		)
		.where(
			and(
				eq(schema.question.id, questionId),
				inArray(schema.question.status, ['pending', 'pending-wrong-politician']),
				isNotNull(schema.question.verifiedAt)
			)
		)
		.returning({
			id: schema.question.id,
			title: schema.question.title,
			body: schema.question.body,
			slug: schema.question.slug,
			userId: schema.question.userId,
			assigneeId: schema.question.assigneeId,
			emailToken: schema.question.emailToken
		});

	if (!question) {
		// tell an unverified question apart from an already moderated one, so the
		// moderator isn't told a never-handled question was already handled
		const [unverified] = await tx
			.select({ id: schema.question.id })
			.from(schema.question)
			.where(
				and(
					eq(schema.question.id, questionId),
					inArray(schema.question.status, ['pending', 'pending-wrong-politician']),
					isNull(schema.question.verifiedAt)
				)
			)
			.limit(1);

		return { error: unverified ? ('not-verified' as const) : ('already-handled' as const) };
	}

	if (!meta) {
		if (action === 'pending-wrong-politician' && proposedPolitician) {
			meta = { proposedPoliticianSlug: proposedPolitician.slug };
		}
	}

	// When creating multiple moderationAction's in a single transaction they will receive the same createdAt and ordering will be undecided.
	// This offset is an ugly solution to keep ordering functional.
	const createdAt = createdAtOffset ? new Date(Date.now() + 1000) : new Date();
	await tx.insert(schema.moderationAction).values({
		id: crypto.randomUUID(),
		moderatorId,
		questionId,
		action,
		rejectionReason,
		note,
		meta,
		createdAt
	});

	// enqueue notification emails to asker/politician on the moderated question
	if (action === 'approved') await enqueueApprovalMails(tx, question);
	else if (action === 'rejected') await enqueueRejectionMail(tx, question, rejectionReason ?? '');
	else if (action === 'pending-wrong-politician' && proposedPolitician)
		await enqueueProposedPoliticianMail(tx, question, proposedPolitician);

	// Note: question contains emailToken - do not return from this function
	return { action };
}

type AutomatedPoliticianChangeType = {
	accepted: boolean;
	question: QuestionType;
	moderationAction: typeof schema.moderationAction.$inferSelect;
	currentPolitician: PoliticianType;
	proposedPolitician: PoliticianType;
};

// Runs when asker accepts or rejects the proposed politician
export async function automatedPoliticianChange({
	accepted,
	question,
	moderationAction,
	currentPolitician,
	proposedPolitician
}: AutomatedPoliticianChangeType) {
	if (accepted) {
		await db.transaction(async (tx) => {
			await updatePolitician(
				question.id,
				proposedPolitician.userId,
				proposedPolitician.fractionId,
				tx
			);

			await moderateQuestion({
				questionId: question.id,
				moderatorId: moderationAction.moderatorId,
				action: 'politician-changed',
				note: `Geautomatiseerde notitie: na bevestiging door vrager Kamerlid aangepast van ${currentPolitician.slug} naar ${proposedPolitician.slug}.`,
				meta: { currentSlug: currentPolitician.slug, newSlug: proposedPolitician.slug },
				tx
			});

			await moderateQuestion({
				questionId: question.id,
				moderatorId: moderationAction.moderatorId,
				action: 'approved',
				note: `Geautomatiseerde notitie: deze vraag werd automatisch goedgekeurd na bevestiging door vrager om Kamerlid aan te passen.`,
				createdAtOffset: true,
				tx
			});
		});
	} else {
		await moderateQuestion({
			questionId: question.id,
			moderatorId: moderationAction.moderatorId,
			action: 'rejected',
			rejectionReason: 'politician_change_rejected',
			note: `Geautomatiseerde notitie: deze vraag werd automatisch afgekeurd na bevestiging door vrager om Kamerlid niet aan te passen.`,
			meta: { currentSlug: currentPolitician.slug, newSlug: proposedPolitician.slug }
		});
	}
}

type ModeratedPoliticianChangeType = {
	questionSlug: string;
	selectedPoliticianSlug: string;
	moderatorId: string;
	sendEmail?: boolean;
};

type ModeratedPoliticianChangeResultType = {
	error?: string;
	message?: string;
};

// Runs when moderator selects a different politician for an approved question
export async function moderatedPoliticianChange({
	questionSlug,
	selectedPoliticianSlug,
	moderatorId,
	sendEmail
}: ModeratedPoliticianChangeType): Promise<ModeratedPoliticianChangeResultType> {
	// Check that politician exists and accepts questions
	const selectedPolitician = await bySlug(selectedPoliticianSlug);
	if (!selectedPolitician) {
		return { error: 'Kamerlid bestaat niet.' };
	}
	if (!selectedPolitician.acceptsQuestions) {
		return { error: 'Dit Kamerlid heeft ervoor gekozen niet openbaar antwoord te geven via VraagHetZe.' };
	}

	return await db.transaction(async (tx) => {
		const question = await getQuestionBySlug(questionSlug);
		if (question.status != 'approved') {
			return { error: 'Vraag heeft niet de juiste status.' };
		}

		const currentPolitician = await getPolitician(question.assigneeId);

		const updatedQuestion = await updatePolitician(
			question.id,
			selectedPolitician.userId,
			selectedPolitician.fractionId,
			tx
		);

		await tx.insert(schema.moderationAction).values({
			id: crypto.randomUUID(),
			moderatorId,
			questionId: question.id,
			action: 'politician-changed',
			note: `Kamerlid door moderator aangepast van ${currentPolitician?.slug} naar ${selectedPolitician.slug}.`,
			meta: { currentSlug: currentPolitician?.slug, newSlug: selectedPolitician.slug }
		});

		if (sendEmail) {
			const asker = await getBasicUserInfoById(updatedQuestion.userId, tx);
			const politician = await getBasicUserInfoById(updatedQuestion.assigneeId, tx);
			await enqueueQuestionNotificationMail(
				tx,
				updatedQuestion,
				asker.name,
				politician.name,
				politician.email
			);
		}

		const base = `Kamerlid is aangepast naar ${selectedPoliticianSlug}`;
		let message: string;
		if (sendEmail){
			message = `${base} en de vraag is gemaild naar het nieuwe Kamerlid.`
		} else {
			message = `${base}.`
		}

		return { message };
	});
}

export async function getProposedPoliticianModerationAction(question: QuestionType) {
	const [moderationAction] = await db
		.select()
		.from(schema.moderationAction)
		.where(
			and(
				eq(schema.moderationAction.questionId, question.id),
				eq(schema.moderationAction.action, 'pending-wrong-politician')
			)
		)
		.orderBy(desc(schema.moderationAction.createdAt))
		.limit(1);

	return moderationAction;
}

type AnswerModeration = {
	answerId: string;
	moderatorId: string;
	action: AnswerStatus;
};

export function moderateAnswer({ answerId, moderatorId, action }: AnswerModeration) {
	return db.transaction(async (tx) => {
		// same guard as on questions: a double-click or a second moderator is a no-op
		const [answer] = await tx
			.update(schema.answer)
			.set({ status: action })
			.where(and(eq(schema.answer.id, answerId), eq(schema.answer.status, 'pending')))
			.returning({ questionId: schema.answer.questionId });

		if (!answer) {
			return { error: 'already-handled' as const };
		}

		await tx.insert(schema.moderationAction).values({
			id: crypto.randomUUID(),
			moderatorId,
			answerId,
			action
		});

		const [question] = await tx
			.select({
				id: schema.question.id,
				title: schema.question.title,
				slug: schema.question.slug,
				askerName: schema.user.name,
				askerEmail: schema.user.email,
				politicianName: politicianUser.name
			})
			.from(schema.question)
			.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
			.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
			.where(eq(schema.question.id, answer.questionId))
			.limit(1);

		if (action === 'update-asker') {
			// notify the asker that a question has been given a non-final answer
			await enqueueUpdateAskerMail(tx, question);
		}

		if (action !== 'approved') return { action };

		// the other replies to this same question can be rejected
		const otherAnswers = await tx
			.update(schema.answer)
			.set({ status: 'rejected' })
			.where(
				and(
					eq(schema.answer.questionId, answer.questionId),
					eq(schema.answer.status, 'pending'),
					ne(schema.answer.id, answerId)
				)
			)
			.returning({ id: schema.answer.id });

		if (otherAnswers.length > 0) {
			await tx.insert(schema.moderationAction).values(
				otherAnswers.map((other) => ({
					id: crypto.randomUUID(),
					moderatorId,
					answerId: other.id,
					action: 'rejected' as const,
					note: AUTOMATIC_REJECTION_NOTE
				}))
			);
		}

		await tx
			.update(schema.question)
			.set({ status: 'answered' })
			.where(eq(schema.question.id, answer.questionId));

		// notify the asker that their question has been answered, and everyone following it
		await enqueueAnswerMail(tx, question);
		await enqueueFollowerMails(tx, question);

		return { action };
	});
}

export const answerModerationSchema = z.discriminatedUnion('action', [
	z.object({
		action: z.literal('approved'),
		answerId: z.string().min(1)
	}),
	z.object({
		action: z.literal('update-asker'),
		answerId: z.string().min(1)
	}),
	z.object({
		action: z.literal('rejected'),
		answerId: z.string().min(1)
	}),
	z.object({
		action: z.literal('redact'),
		answerId: z.string().min(1),
		searchTexts: jsonCodec(z.array(z.string())),
		replaceTexts: jsonCodec(z.array(z.string()))
	}),
	z.object({
		action: z.literal('preview'),
		answerId: z.string().min(1),
		searchTexts: jsonCodec(z.array(z.string())),
		replaceTexts: jsonCodec(z.array(z.string()))
	}),
	z.object({
		action: z.literal('addRedaction'),
		answerId: z.string().min(1),
		searchTexts: jsonCodec(z.array(z.string())),
		replaceTexts: jsonCodec(z.array(z.string()))
	}),
	z.object({
		action: z.literal('change-politician'),
		answerId: z.string().min(1),
		selectedPoliticianSlug: z.string().min(1),
		sendEmail: z.coerce.boolean().default(false)
	})
]);
export type AnswerModerationType = z.infer<typeof answerModerationSchema>['action'];

type RedactModerationType = Pick<
	Extract<z.infer<typeof answerModerationSchema>, { action: 'redact' }>,
	'answerId' | 'searchTexts' | 'replaceTexts'
>;
type ChangePoliticianModerationType = Extract<z.infer<typeof answerModerationSchema>, { action: 'change-politician' }>;

type defaultAnswerModerationActionType = {
	request: Request;
	user?: UserType;
};

type defaultAnswerModerationActionResult = {
	success: boolean;
	action: AnswerModerationType;
	statusCode?: number;
	message?: string;
	flashType?: 'success' | 'neutral' | 'error';
	answerId?: string;
	searchTexts?: string[];
	replaceTexts?: string[];
	redactedBody?: string;
};

type DefaultReturnValues = {
	action: AnswerModerationType,
	answerId: string;
};

export const defaultAnswerModerationAction = async ({
	request,
	user
}: defaultAnswerModerationActionType): Promise<defaultAnswerModerationActionResult> => {
	const result = await validateForm(request, answerModerationSchema);
	const defaultReturnValues: DefaultReturnValues = { action: result.data.action as AnswerModerationType, answerId: '' };
	if (!result.valid || !user)
		return { ...defaultReturnValues, success: false, statusCode: 400, message: 'Ongeldige aanvraag.' };

	defaultReturnValues.answerId = result.data.answerId;

	const processed = await processTemporaryModerationAction(defaultReturnValues, user.id, result);
	if (processed) return processed;

	const outcome = await moderateAnswer({
		answerId: result.data.answerId,
		moderatorId: user.id,
		action: defaultReturnValues.action as AnswerStatus
	});

	if ('error' in outcome)
		return { ...defaultReturnValues, success: false, statusCode: 409, message: 'Dit antwoord is al behandeld.' };

	const message =
		defaultReturnValues.action == 'approved'
			? 'Je hebt het antwoord goedgekeurd'
			: defaultReturnValues.action == 'rejected'
				? 'Je hebt het antwoord afgewezen'
				: defaultReturnValues.action == 'update-asker'
					? 'Het antwoord kan door de vraagsteller ingezien worden'
					: '';
	const flashType = defaultReturnValues.action == 'approved' || defaultReturnValues.action == 'update-asker' ? 'success' : 'neutral';

	return {
		...defaultReturnValues,
		success: true,
		statusCode: 200,
		message,
		flashType
	};
};

const processTemporaryModerationAction = async (
	defaultReturnValues: DefaultReturnValues,
	userId: string,
	result: Awaited<ReturnType<typeof validateForm<typeof answerModerationSchema>>>
): Promise<defaultAnswerModerationActionResult | undefined> => {
	if (['redact', 'preview', 'addRedaction'].includes(defaultReturnValues.action)) {
		const data = result.data as RedactModerationType;
		const redactedBody = await calculateRedactedBody({
			answerId: data.answerId,
			searchTexts: data.searchTexts,
			replaceTexts: data.replaceTexts
		});

		if (defaultReturnValues.action == 'redact') {
			await commitRedaction(
				userId,
				data.answerId,
				data.searchTexts,
				data.replaceTexts,
				redactedBody
			);

			return {
				...defaultReturnValues,
				success: true,
				message: 'Het antwoord is geredigeerd.',
				flashType: 'success'
			};
		} else {
			const searchTexts = data.searchTexts;
			const replaceTexts = data.replaceTexts;
			if (defaultReturnValues.action === 'addRedaction') {
				searchTexts.push('');
				replaceTexts.push('<verwijderd>');
			}
			return {
				...defaultReturnValues,
				success: true,
				redactedBody,
				searchTexts: searchTexts,
				replaceTexts: replaceTexts
			};
		}
	} else if (defaultReturnValues.action == 'change-politician') {
		const data = result.data as ChangePoliticianModerationType;
		const answer = await getAnswer(data.answerId);
		const question = await getQuestion(answer.questionId);
		const changed = await moderatedPoliticianChange({
			questionSlug: question.slug,
			selectedPoliticianSlug: data.selectedPoliticianSlug,
			moderatorId: userId,
			sendEmail: data.sendEmail
		});

		const success = !changed.error;
		const statusCode = changed.error ? 400 : 200;
		const message = changed.error ?? changed.message;
		const flashType = changed.error ? 'error' : 'success';
		return {
			...defaultReturnValues,
			success,
			statusCode,
			message,
			flashType
		};
	}
};

// Given arrays of searchTexts and replaceTexts, replace each searchText with replaceText using the PostgreSQL
// function regexp_replace
const calculateRedactedBody = async ({
	answerId,
	searchTexts,
	replaceTexts
}: RedactModerationType) => {
	let query: SQL<string> = sql`body`;
	let toChange: SQL<string> = sql`body`;
	if (searchTexts.length > 0) {
		for (const [index, searchText] of searchTexts.entries()) {
			if (!searchText) continue;
			const replaceText = replaceTexts[index];
			const segment = sql<string>`regexp_replace(${toChange}, f_regexp_escape(${searchText}), ${replaceText}, 'g')`;
			toChange = segment;
			query = segment;
		}
	}
	const [answer] = await db
		.select({
			redactedBody: sql<string>`${query}`
		})
		.from(schema.answer)
		.where(eq(schema.answer.id, answerId));
	return answer.redactedBody;
};

const commitRedaction = async (
	moderatorId: string,
	answerId: string,
	searchTexts: string[],
	replaceTexts: string[],
	redactedBody: string
) => {
	await db.transaction(async (tx) => {
		const rows = await tx
			.select({ body: schema.answer.body })
			.from(schema.answer)
			.where(eq(schema.answer.id, answerId));
		const originalBody = rows[0].body;

		await tx
			.update(schema.answer)
			.set({ body: redactedBody })
			.where(eq(schema.answer.id, answerId));

		const meta = {
			searchTexts: searchTexts,
			replaceTexts: replaceTexts,
			original: originalBody,
			redacted: redactedBody
		};

		await tx.insert(schema.moderationAction).values({
			id: crypto.randomUUID(),
			moderatorId,
			answerId,
			action: 'answer-redacted',
			meta
		});
	});
};
