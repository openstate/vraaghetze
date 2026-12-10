import { relations, sql } from 'drizzle-orm';
import {
	pgTable,
	text,
	boolean,
	timestamp,
	integer,
	jsonb,
	check,
	customType,
	index,
	unique
} from 'drizzle-orm/pg-core';
import { account, session, user } from './auth.schema';
import type { InboundEmail } from '../email/parse-inbound';
import type { AnswerStatus, InboxStatus, QuestionStatus } from '$lib/moderation';
import type { schema } from '.';

// --- TABLES ---

// postgres full-text search vector
const tsvector = customType<{ data: string; driverData: string }>({ dataType: () => 'tsvector' });

export type FractionRole = 'member' | 'chair';

export type ModerationAction =
	| 'pending'
	| 'pending-wrong-politician'
	| 'approved'
	| 'rejected'
	| 'update-asker'
	| 'politician-changed'
	| 'note-added'
	| 'answer-redacted'
	| 'question-redacted';

export type MetaType = {
	// used to denote the politician for action pending-wrong-politician
	proposedPoliticianSlug?: string;
	// used to denote the change of politician for action politician-changed
	currentSlug?: string;
	newSlug?: string;
	// used to denoted text searched for and replace text, and original and redacted body for action answer-redacted and question-redacted
	searchTexts?: string[];
	replaceTexts?: string[];
	original?: string;
	redacted?: string;
};

export type ModerationActionDetailsType = typeof schema.moderationAction.$inferSelect & {
	moderatorName?: string | null;
};

const postColumns = {
	id: text().primaryKey(),
	userId: text()
		.references(() => user.id)
		.notNull(),
	body: text().notNull(),
	createdAt: timestamp().defaultNow().notNull(),
	updatedAt: timestamp()
		.defaultNow()
		.$onUpdate(() => new Date())
		.notNull()
};

export const question = pgTable(
	'question',
	{
		...postColumns,
		status: text().$type<QuestionStatus>().default('pending').notNull(),
		title: text().notNull(),
		slug: text().unique().notNull(),
		assigneeId: text()
			.references(() => user.id)
			.notNull(),
		// snapshot of the assignee's fraction, so later party switches don't rewrite history
		assigneeFractionId: text().references(() => fraction.id),
		verifiedAt: timestamp(),
		// routing token for the politician's reply, generated at approval
		emailToken: text().unique(),
		// weighted vector for searching and finding related questions (A/B/C is for weighting)
		searchVector: tsvector()
			.generatedAlwaysAs(
				sql`setweight(to_tsvector('dutch', "title"), 'A') || setweight(to_tsvector('dutch', "body"), 'C')`
			)
			.notNull(),
		// When was reminder sent to politician?
		remindedAt: timestamp(),
		// the date used to decide when sending reminders. Updated when question is approved (the moment the email is sent)
		// or when the politician is changed
		referenceDate: timestamp().defaultNow().notNull(),
		// When asker does not respond to a change-politician proposal by moderator a reminder is sent
		askerRemindedAt: timestamp()
	},
	(table) => [
		index('question_search_idx').using('gin', table.searchVector),
		index('question_created_at_idx').on(table.createdAt),
		index('question_reference_date_idx').on(table.referenceDate),
		index('question_user_id_idx').on(table.userId),
		index('question_assignee_id_idx').on(table.assigneeId),
		index('question_assignee_fraction_id_idx').on(table.assigneeFractionId)
	]
);

export const answer = pgTable(
	'answer',
	{
		...postColumns,
		status: text().$type<AnswerStatus>().default('pending').notNull(),
		questionId: text()
			.references(() => question.id, { onDelete: 'cascade' })
			.notNull(),
		// weighted vector for searching and finding related answers (A/B/C is for weighting)
		searchVector: tsvector()
			.generatedAlwaysAs(sql`setweight(to_tsvector('dutch', "body"), 'B')`)
			.notNull()
	},
	(table) => [
		index('answer_search_idx').using('gin', table.searchVector),
		index('answer_question_id_idx').on(table.questionId),
		index('answer_user_id_idx').on(table.userId)
	]
);

export const questionFollow = pgTable(
	'question_follow',
	{
		id: text().primaryKey(),
		questionId: text()
			.references(() => question.id, { onDelete: 'cascade' })
			.notNull(),
		userId: text()
			.references(() => user.id, { onDelete: 'cascade' })
			.notNull(),
		createdAt: timestamp().defaultNow().notNull()
	},
	(table) => [
		unique('question_follow_question_user_key').on(table.questionId, table.userId),
		index('question_follow_user_id_idx').on(table.userId)
	]
);

export const moderationAction = pgTable(
	'moderation_action',
	{
		id: text().primaryKey(),
		moderatorId: text()
			.references(() => user.id)
			.notNull(),
		questionId: text().references(() => question.id),
		answerId: text().references(() => answer.id),
		action: text().$type<ModerationAction>().notNull(),
		// reason sent to the user
		rejectionReason: text(),
		// internal free-text note from the moderator
		note: text(),
		// additional information, e.g. slug of politician chosen by moderator if original politician was not correct one
		meta: jsonb().$type<MetaType>(),
		createdAt: timestamp().defaultNow().notNull()
	},
	(table) => [
		// a moderation action targets either a question or an answer, never both
		check(
			'moderation_action_target',
			sql`(${table.questionId} is null) != (${table.answerId} is null)`
		),
		index('moderation_action_created_at_idx').on(table.createdAt),
		index('moderation_action_question_id_idx').on(table.questionId),
		index('moderation_action_answer_id_idx').on(table.answerId),
		index('moderation_action_moderator_id_idx').on(table.moderatorId)
	]
);

export type OutboxKind =
	| 'question-confirmation'
	| 'question-notification'
	| 'question-reminder' // TODO refactor to question-reminder-politician - also migrate db
	| 'question-reminder-asker'
	| 'moderation-notification'
	| 'answer-notification'
	| 'follow-notification'
	| 'magic-link';

export type OutboxStatus = 'queued' | 'sending' | 'sent' | 'failed';

export const outbox = pgTable(
	'outbox',
	{
		id: text().primaryKey(),
		kind: text().$type<OutboxKind>().notNull(),
		questionId: text().references(() => question.id, { onDelete: 'cascade' }),
		recipient: text().notNull(),
		replyTo: text(),
		subject: text().notNull(),
		body: text().notNull(),
		status: text().$type<OutboxStatus>().default('queued').notNull(),
		attempts: integer().default(0).notNull(),
		lastError: text(),
		expiresAt: timestamp(),
		nextAttemptAt: timestamp().defaultNow().notNull(),
		sentAt: timestamp(),
		createdAt: timestamp().defaultNow().notNull()
	},
	(table) => [
		index('outbox_sweep_idx').on(table.status, table.nextAttemptAt),
		index('outbox_question_id_idx').on(table.questionId)
	]
);

export type SocialNetwork = 'mastodon' | 'bluesky';

// posts announcing an approved answer, delivered by the same background job as the mail outbox
export const socialOutbox = pgTable(
	'social_outbox',
	{
		id: text().primaryKey(),
		network: text().$type<SocialNetwork>().notNull(),
		questionId: text()
			.notNull()
			.references(() => question.id, { onDelete: 'cascade' }),
		answerId: text()
			.notNull()
			.references(() => answer.id, { onDelete: 'cascade' }),
		text: text().notNull(),
		url: text().notNull(),
		// sent along so a retry after a lost response does not post twice: the Idempotency-Key
		// on Mastodon, the record key on Bluesky
		idempotencyKey: text().notNull(),
		status: text().$type<OutboxStatus>().default('queued').notNull(),
		attempts: integer().default(0).notNull(),
		lastError: text(),
		remoteUrl: text(),
		nextAttemptAt: timestamp().defaultNow().notNull(),
		sentAt: timestamp(),
		createdAt: timestamp().defaultNow().notNull()
	},
	(table) => [
		index('social_outbox_sweep_idx').on(table.status, table.nextAttemptAt),
		index('social_outbox_question_id_idx').on(table.questionId),
		unique('social_outbox_answer_network_unique').on(table.answerId, table.network)
	]
);

const binary = customType<{
	data: Uint8Array;
	default: false;
}>({
	dataType() {
		return 'bytea';
	}
});

export const inbox = pgTable(
	'inbox',
	{
		id: text().primaryKey(),
		dedupKey: text().unique(),
		fromAddress: text().notNull(),
		token: text(),
		subject: text(),
		dkimVerified: boolean().default(false).notNull(),
		payload: jsonb().$type<InboundEmail>().notNull(),
		status: text().$type<InboxStatus>().default('received').notNull(),
		reason: text(),
		answerId: text().references(() => answer.id),
		receivedAt: timestamp().defaultNow().notNull(),
		processedAt: timestamp(),
		bodyBytes: binary()
	},
	(table) => [
		index('inbox_token_idx').on(table.token),
		index('inbox_answer_id_idx').on(table.answerId)
	]
);

export const politician = pgTable(
	'politician',
	{
		id: text().primaryKey(),
		slug: text().unique().notNull(),
		userId: text()
			.unique()
			.references(() => user.id, { onDelete: 'cascade' })
			.notNull(),
		isActive: boolean().default(true).notNull(),
		fractionId: text()
			.references(() => fraction.id)
			.notNull(),
		fractionRole: text().$type<FractionRole>().notNull(),
		createdAt: timestamp().defaultNow().notNull(),
		updatedAt: timestamp()
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
		acceptsQuestions: boolean().default(true).notNull()
	},
	(table) => [index('politician_fraction_id_idx').on(table.fractionId)]
);

export const fraction = pgTable('fraction', {
	id: text().primaryKey(),
	slug: text().unique().notNull(),
	name: text().notNull(),
	abbreviation: text(),
	isActive: boolean().default(true).notNull()
});

export const commission = pgTable('commission', {
	id: text().primaryKey(),
	abbreviation: text().notNull(),
	// the official name ("Vaste commissie voor Justitie en Veiligheid")
	name: text().notNull(),
	// the name the Kamer itself puts on the web ("Justitie en Veiligheid")
	shortName: text().notNull(),
	// how the Kamer groups them in its own index ("Vaste commissies")
	kind: text().notNull()
});

export const commissionMembership = pgTable(
	'commission_membership',
	{
		id: text().primaryKey(),
		politicianId: text()
			.references(() => politician.id, { onDelete: 'cascade' })
			.notNull(),
		commissionId: text()
			.references(() => commission.id, { onDelete: 'cascade' })
			.notNull(),
		startedAt: timestamp().notNull(),
		function: text().default('Lid').notNull(),
		permanent: boolean().default(true).notNull()
	},
	(table) => [
		index('commission_membership_politician_id_idx').on(table.politicianId),
		index('commission_membership_commission_id_idx').on(table.commissionId)
	]
);

// --- RELATIONS ---

export const fractionRelations = relations(fraction, ({ many }) => ({
	politicians: many(politician),
	questions: many(question)
}));

export const politicianProfileRelations = relations(politician, ({ one, many }) => ({
	user: one(user, {
		fields: [politician.userId],
		references: [user.id]
	}),
	fraction: one(fraction, {
		fields: [politician.fractionId],
		references: [fraction.id]
	}),
	commissionMemberships: many(commissionMembership)
}));

export const commissionRelations = relations(commission, ({ many }) => ({
	memberships: many(commissionMembership)
}));

export const commissionMembershipRelations = relations(commissionMembership, ({ one }) => ({
	politician: one(politician, {
		fields: [commissionMembership.politicianId],
		references: [politician.id]
	}),
	commission: one(commission, {
		fields: [commissionMembership.commissionId],
		references: [commission.id]
	})
}));

export const questionRelations = relations(question, ({ one, many }) => ({
	answer: one(answer),
	user: one(user, {
		fields: [question.userId],
		references: [user.id]
	}),
	fraction: one(fraction, {
		fields: [question.assigneeFractionId],
		references: [fraction.id]
	}),
	assignee: one(user, {
		fields: [question.assigneeId],
		references: [user.id],
		relationName: 'assignedQuestions'
	}),
	moderationActions: many(moderationAction),
	outboxMails: many(outbox),
	follows: many(questionFollow)
}));

export const questionFollowRelations = relations(questionFollow, ({ one }) => ({
	question: one(question, {
		fields: [questionFollow.questionId],
		references: [question.id]
	}),
	user: one(user, {
		fields: [questionFollow.userId],
		references: [user.id]
	})
}));

export const outboxRelations = relations(outbox, ({ one }) => ({
	question: one(question, {
		fields: [outbox.questionId],
		references: [question.id]
	})
}));

export const inboxRelations = relations(inbox, ({ one }) => ({
	answer: one(answer, {
		fields: [inbox.answerId],
		references: [answer.id]
	})
}));

export const answerRelations = relations(answer, ({ one, many }) => ({
	question: one(question, {
		fields: [answer.questionId],
		references: [question.id]
	}),
	user: one(user, {
		fields: [answer.userId],
		references: [user.id]
	}),
	moderationActions: many(moderationAction)
}));

export const moderationActionRelations = relations(moderationAction, ({ one }) => ({
	question: one(question, {
		fields: [moderationAction.questionId],
		references: [question.id]
	}),
	answer: one(answer, {
		fields: [moderationAction.answerId],
		references: [answer.id]
	}),
	moderator: one(user, {
		fields: [moderationAction.moderatorId],
		references: [user.id]
	})
}));

// This object overrides the automatically generated one in auth.schema.ts,
// so that we can add our application specific relations to it. Drizzle is working
// on a `defineRelationsPart` API, this is in beta as of 2026-04-15. I am waiting
// on better-auth to update to the new API before I can clean this up. See:
// https://github.com/better-auth/better-auth/pull/9489
export const userRelations = relations(user, ({ one, many }) => ({
	sessions: many(session),
	accounts: many(account),
	politicianProfile: one(politician, {
		fields: [user.id],
		references: [politician.userId]
	}),
	questions: many(question),
	answers: many(answer),
	assignedQuestions: many(question, { relationName: 'assignedQuestions' }),
	moderationActions: many(moderationAction),
	follows: many(questionFollow)
}));
