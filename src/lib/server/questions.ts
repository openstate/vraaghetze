import {
	and,
	count,
	desc,
	eq,
	gt,
	inArray,
	isNull,
	lt,
	ne,
	notExists,
	or,
	sql,
	type SQL
} from 'drizzle-orm';
import { db, schema, type Transaction } from '$lib/server/db';
import { sendConfirmationMail } from '$lib/server/email/templates';
import { splitWords } from '$lib/server/search';
import { slugify, slugifyUnique } from '$lib/server/utils/slug';
import { hasPermission } from '$lib/permissions';
import type { AnswerStatus, QuestionStatus } from '$lib/moderation';
import type { QuestionFollowersType } from '$lib/questions';
import { getFollowersInformation } from './follows';
import { newerAnswer, politicianUser } from './general';
import { DAY_MS, REMOVE_QUESTION_AFTER_WEEKS } from '$lib/general';
import { formatDateTime } from '$lib/date-time';

// approved rows for everyone, a signed-in user also sees their own regardless of status (also viewable by moderator/admin)
export const isVisibleTo = (table: typeof schema.question, viewerId: string | null, viewerRole: string | null) => {
	const specialRole = ['moderator', 'admin'].includes(viewerRole || '');

	return or(
		inArray(table.status, ['approved', 'answered']),
		viewerId && viewerRole ? or(eq(table.userId, viewerId), specialRole ? sql`true` : sql`false`) : undefined
	);
}

export const answerIsVisibleTo = (
	table: typeof schema.answer | typeof newerAnswer,
	viewerId: string | null
) => or(eq(table.status, 'approved'), viewerId ? eq(table.userId, viewerId) : undefined);

// a politician can follow up on a pending or rejected answer, so a question may have several.
// join only the newest visible one, otherwise the question repeats once per answer
export const latestAnswer = (viewerId: string | null) =>
	and(
		eq(schema.answer.questionId, schema.question.id),
		answerIsVisibleTo(schema.answer, viewerId),
		notExists(
			db
				.select({ newer: sql`1` })
				.from(newerAnswer)
				.where(
					and(
						eq(newerAnswer.questionId, schema.question.id),
						answerIsVisibleTo(newerAnswer, viewerId),
						gt(newerAnswer.createdAt, schema.answer.createdAt)
					)
				)
		)
	);

export const answerColumns = {
	answerBody: schema.answer.body,
	answerCreatedAt: schema.answer.createdAt
};

type AnswerRowLimited = {
	answerBody: string | null;
	answerCreatedAt: Date | null;
};

// fold the flat left-joined answer columns into a nested object, null when unanswered
export const nestAnswer = <Row extends AnswerRowLimited>(rows: Row[]) =>
	rows.map(({ answerBody, answerCreatedAt, ...question }) => ({
		...question,
		answer:
			answerBody === null || answerCreatedAt === null
				? null
				: { body: answerBody, createdAt: answerCreatedAt }
	}));

type QuestionIdLimited = {
	questionId: string;
};

// fold the follow columns into a nested object, null when not following
export const nestFollow = <Row extends QuestionIdLimited>(
	rows: Row[],
	followers: (QuestionFollowersType & {questionId: string})[]
) => {
	const followersDict = Object.fromEntries(
		followers.map(({ questionId, ...rest }) => [questionId, rest])
	);
	return rows.map(({ questionId, ...question }) => ({
		...question,
		followers:
			questionId in followersDict
				? {
						followers: followersDict[questionId].followers,
						isFollowing: followersDict[questionId].isFollowing
					}
				: null
	}));
};

// what a question card renders, wherever questions are listed
export const cardColumns = {
	slug: schema.question.slug,
	title: schema.question.title,
	status: schema.question.status,
	createdAt: schema.question.createdAt,
	remindedAt: schema.question.remindedAt,
	authorName: schema.user.name,
	politicianName: politicianUser.name,
	politicianSlug: schema.politician.slug,
	fraction: schema.fraction.abbreviation,
	fractionName: schema.fraction.name,
	...answerColumns
};

// the public record of what this politician was asked
export async function listForPolitician(slug: string, limit: number, viewerId: string | null) {
	const rows = await db
		.select({
			...cardColumns,
			isAsker: sql<boolean>`coalesce(${schema.question.userId} = ${viewerId}, false)`,
			questionId: schema.question.id,
			followers: db.$count(schema.questionFollow, eq(schema.questionFollow.questionId, schema.question.id)).as('followers')
		})
		.from(schema.question)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.innerJoin(schema.politician, eq(schema.question.assigneeId, schema.politician.userId))
		.leftJoin(schema.fraction, eq(schema.question.assigneeFractionId, schema.fraction.id))
		.leftJoin(schema.answer, latestAnswer(null))
		.where(
			and(
				eq(schema.politician.slug, slug),
				inArray(schema.question.status, ['approved', 'answered'])
			)
		)
		.orderBy(desc(schema.question.createdAt))
		.limit(limit);

	const questionIds = rows.map(row => row.questionId);
	const followers = await getFollowersInformation(questionIds, viewerId);

	return nestFollow(nestAnswer(rows), followers);
}

// the homepage showcase, so only publicly answered questions, the freshest answer first
export async function listAnswered(limit: number) {
	const rows = await db
		.select(cardColumns)
		.from(schema.question)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.innerJoin(schema.politician, eq(schema.question.assigneeId, schema.politician.userId))
		.leftJoin(schema.fraction, eq(schema.question.assigneeFractionId, schema.fraction.id))
		.innerJoin(schema.answer, latestAnswer(null))
		.where(eq(schema.question.status, 'answered'))
		.orderBy(desc(schema.answer.createdAt))
		.limit(limit);

	// the inner join guarantees an answer, so nest it without the null case
	return rows.map(({ answerBody, answerCreatedAt, ...question }) => ({
		...question,
		answer: { body: answerBody, createdAt: answerCreatedAt }
	}));
}

export type QuestionStat =
	'questionsAsked' | 'questionsAnswered' | 'politicians' | 'averageAnswerTime';

export const questionStats = async (): Promise<Record<QuestionStat, number>> => {
	const questionsAsked = await db.$count(
		schema.question,
		inArray(schema.question.status, ['approved', 'answered'])
	);
	const questionsAnswered = await db.$count(
		schema.question,
		eq(schema.question.status, 'answered')
	);
	const politicians = await db.$count(
		schema.politician,
		and(eq(schema.politician.isActive, true), eq(schema.politician.acceptsQuestions, true))
	);
	// averageAnswerTime is average time between sending the email to the politician and receiving the reply, in seconds
	const averageAnswerTime = await db
		.select({
			value: sql<number>`avg(extract(epoch from ${schema.inbox.receivedAt} - ${schema.moderationAction.createdAt}))`
		})
		.from(schema.question)
		.innerJoin(schema.moderationAction, eq(schema.question.id, schema.moderationAction.questionId))
		.innerJoin(schema.answer, eq(schema.question.id, schema.answer.questionId))
		.innerJoin(schema.inbox, eq(schema.answer.id, schema.inbox.answerId))
		.where(
			and(
				eq(schema.question.status, 'answered'),
				eq(schema.moderationAction.action, 'approved'),
				eq(schema.answer.status, 'approved')
			)
		);

	return {
		questionsAsked,
		questionsAnswered,
		politicians,
		averageAnswerTime: averageAnswerTime[0].value
	};
};

// the similarity searching already excludes stopwords, but we should also exclude the following from matching
const QUESTION_WORDS = new Set([
	'hoe',
	'hoelang',
	'hoeveel',
	'hoezo',
	'waar',
	'waarin',
	'waarmee',
	'waarom',
	'waarop',
	'waarover',
	'waaruit',
	'waarvoor',
	'wanneer',
	'wat',
	'welk',
	'welke',
	'wie'
]);

const isSubjectWord = (word: string) => !QUESTION_WORDS.has(word.toLowerCase());

// :* turns the term into a prefix match, so 'stikstof' also finds 'stikstofcrisis'
const queryTerm = (lexeme: string, prefix: boolean) =>
	`'${lexeme.replaceAll("'", "''")}'${prefix ? ':*' : ''}`;

const MIN_COMPOUND_PART = 5;
const MIN_COMPOUND_REST = 3;

// a lexeme and every cut of it, so 'stikstofcrisis' also finds 'stikstof' and 'crisis'
function compoundTerms(lexeme: string) {
	const terms = [queryTerm(lexeme, lexeme.length >= MIN_COMPOUND_PART)];

	for (
		let partLength = MIN_COMPOUND_PART;
		partLength <= lexeme.length - MIN_COMPOUND_REST;
		partLength++
	) {
		terms.push(queryTerm(lexeme.slice(0, partLength), false));
		terms.push(queryTerm(lexeme.slice(-partLength), false));
	}

	return terms;
}

// approved questions matching any of the terms, best overlap first
async function rankedByTerms(terms: Set<string>, scope: SQL, limit: number) {
	// OR-ed, so any shared word makes another question a candidate
	const query = sql`to_tsquery('dutch', ${[...terms].join(' | ')})`;

	const rows = await db
		.select({
			...cardColumns,
			body: schema.question.body
		})
		.from(schema.question)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.innerJoin(schema.politician, eq(schema.question.assigneeId, schema.politician.userId))
		.leftJoin(schema.fraction, eq(schema.question.assigneeFractionId, schema.fraction.id))
		.leftJoin(schema.answer, latestAnswer(null))
		.where(
			and(
				// approved only and no viewer, so this shows nothing /vragen does not already show
				inArray(schema.question.status, ['approved', 'answered']),
				scope,
				sql`${schema.question.searchVector} @@ ${query}`
			)
		)
		// the strongest overlap first, the newest question among equals
		.orderBy(
			desc(sql`ts_rank(${schema.question.searchVector}, ${query})`),
			desc(schema.question.createdAt)
		)
		.limit(limit);

	return nestAnswer(rows);
}

// what else was asked about the same subject, shown under a question
export async function relatedTo(slug: string, limit: number) {
	const [source] = await db
		// every non-stop word of the title and body
		.select({ lexemes: sql<string[]>`tsvector_to_array(${schema.question.searchVector})` })
		.from(schema.question)
		.where(eq(schema.question.slug, slug))
		.limit(1);

	const lexemes = source?.lexemes.filter(isSubjectWord) ?? [];
	if (lexemes.length === 0) return [];

	const terms = new Set(lexemes.flatMap((lexeme) => compoundTerms(lexeme)));

	return rankedByTerms(terms, ne(schema.question.slug, slug), limit);
}

// how many words of the typed text end up in the query, so a long body stays affordable
// to search for while the asker is still typing
const SIMILAR_MAX_WORDS = 12;

// what the picked politician's fraction was already asked, from the text an asker is typing.
// the sibling of relatedTo for people who have no question yet, so duplicates surface
// before one is created
export async function similarForFraction(text: string, politicianId: string, limit: number) {
	const words = splitWords(text).filter(isSubjectWord).slice(0, SIMILAR_MAX_WORDS);
	if (words.length === 0) return [];

	// to_tsquery normalises the terms itself, so raw words need no stemming beforehand
	const terms = new Set(words.flatMap((word) => compoundTerms(word)));

	// the fraction the picked politician sits in, empty when they are unknown or inactive
	const askableFraction = db
		.select({ fractionId: schema.politician.fractionId })
		.from(schema.politician)
		.where(and(eq(schema.politician.id, politicianId), eq(schema.politician.isActive, true)));

	// the fraction a question was addressed to, snapshotted when it was asked
	return rankedByTerms(terms, inArray(schema.question.assigneeFractionId, askableFraction), limit);
}

export type SimilarType = Awaited<ReturnType<typeof similarForFraction>>[0];

// a public figure about a politician, so it counts approved rows only, whoever is looking
export async function statsForPolitician(slug: string) {
	const [stats] = await db
		.select({
			total: count(),
			answered: count(schema.answer.id)
		})
		.from(schema.question)
		.innerJoin(schema.politician, eq(schema.question.assigneeId, schema.politician.userId))
		// no viewer, so this joins the newest approved answer and nothing else
		.leftJoin(schema.answer, latestAnswer(null))
		.where(
			and(
				eq(schema.politician.slug, slug),
				inArray(schema.question.status, ['approved', 'answered'])
			)
		);

	return stats;
}

export async function listForUser(userId: string) {
	const rows = await db
		// the owner's own list is the one place a card also shows the moderation status
		.select({
			...cardColumns,
			status: schema.question.status,
			isAsker: sql<boolean>`true`,
			questionId: schema.question.id,
			followers: db.$count(schema.questionFollow, eq(schema.questionFollow.questionId, schema.question.id)).as('followers')
		 })
		.from(schema.question)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.innerJoin(schema.politician, eq(schema.question.assigneeId, schema.politician.userId))
		.leftJoin(schema.fraction, eq(schema.question.assigneeFractionId, schema.fraction.id))
		.leftJoin(schema.answer, latestAnswer(userId))
		// no status filter: the owner sees all their own questions, verified or not
		.where(eq(schema.question.userId, userId))
		.orderBy(desc(schema.question.createdAt));

	const questionIds = rows.map(row => row.questionId);
	const followers = await getFollowersInformation(questionIds, userId);

	return nestFollow(nestAnswer(rows), followers);
}

export type QuestionType = {
	id: string;
	title: string;
	body: string;
	status: QuestionStatus;
	createdAt: Date;
	remindedAt: Date | null;
	authorName: string;
	isAsker: boolean;
	assigneeName: string;
	assigneeSlug: string;
	fraction: string | null;
	fractionName: string | null;
};

export type AnswerType = {
	id: string;
	userId: string;
	body: string;
	status: AnswerStatus;
	createdAt: Date;
	authorName: string;
	authorSlug: string;
	fraction: string | null;
	fractionName: string | null;
};

export async function forSlugPage(slug: string, viewerId: string | null, viewerRole: string | null) {
	const [question]: QuestionType[] = await db
		.select({
			id: schema.question.id,
			title: schema.question.title,
			body: schema.question.body,
			status: schema.question.status,
			createdAt: schema.question.createdAt,
			remindedAt: schema.question.remindedAt,
			authorName: schema.user.name,
			// the asker is mailed anyway and so never follows, but their id stays on the server
			isAsker: sql<boolean>`coalesce(${schema.question.userId} = ${viewerId}, false)`,
			assigneeName: politicianUser.name,
			assigneeSlug: schema.politician.slug,
			fraction: schema.fraction.abbreviation,
			fractionName: schema.fraction.name
		})
		.from(schema.question)
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.innerJoin(schema.politician, eq(schema.question.assigneeId, schema.politician.userId))
		.leftJoin(schema.fraction, eq(schema.question.assigneeFractionId, schema.fraction.id))
		.where(and(eq(schema.question.slug, slug), isVisibleTo(schema.question, viewerId, viewerRole)))
		.limit(1);

	// the question doesn't exist or the viewer can't see it, which is indistinguishable on purpose
	if (!question) return { question: null, answer: null, informativeAnswers: [] };

	const [answer]: AnswerType[] = await db
		.select({
			id: schema.answer.id,
			userId: schema.answer.userId,
			body: schema.answer.body,
			status: schema.answer.status,
			createdAt: schema.answer.createdAt,
			authorName: schema.user.name,
			authorSlug: schema.politician.slug,
			fraction: schema.fraction.abbreviation,
			fractionName: schema.fraction.name
		})
		.from(schema.answer)
		.innerJoin(schema.user, eq(schema.answer.userId, schema.user.id))
		.innerJoin(schema.politician, eq(schema.answer.userId, schema.politician.userId))
		.leftJoin(schema.fraction, eq(schema.politician.fractionId, schema.fraction.id))
		.where(
			and(eq(schema.answer.questionId, question.id), answerIsVisibleTo(schema.answer, viewerId))
		)
		// a follow-up reply supersedes the one before it
		.orderBy(desc(schema.answer.createdAt))
		.limit(1);

	// The asker, and answer author, can see informative non-definitive answers
	let informativeAnswers: AnswerType[] = await db
		.select({
			id: schema.answer.id,
			userId: schema.answer.userId,
			body: schema.answer.body,
			status: schema.answer.status,
			createdAt: schema.answer.createdAt,
			authorName: schema.user.name,
			authorSlug: schema.politician.slug,
			fraction: schema.fraction.abbreviation,
			fractionName: schema.fraction.name
		})
		.from(schema.answer)
		.innerJoin(schema.user, eq(schema.answer.userId, schema.user.id))
		.innerJoin(schema.politician, eq(schema.answer.userId, schema.politician.userId))
		.leftJoin(schema.fraction, eq(schema.politician.fractionId, schema.fraction.id))
		.where(and(eq(schema.answer.questionId, question.id), eq(schema.answer.status, 'update-asker')))
		.orderBy(desc(schema.answer.createdAt));

	if (!question.isAsker) {
		informativeAnswers = informativeAnswers.filter((a) => a.userId === viewerId);
	}

	return { question, answer: answer ?? null, informativeAnswers };
}

const reservedSlugs = ['stellen'] as const;

async function slugifyUniqueQuestion(tx: Transaction, title: string) {
	const base = slugify(title) || 'vraag';

	const existing = await tx
		.select({ slug: schema.question.slug })
		.from(schema.question)
		.where(
			or(eq(schema.question.slug, base), sql`${schema.question.slug} ~ ${`^${base}-[0-9]+$`}`)
		);

	const taken = new Set<string>([...reservedSlugs, ...existing.map((row) => row.slug)]);

	return slugifyUnique(base, taken);
}

type CreateQuestion = {
	name: string;
	email: string;
	title: string;
	body: string;
	politicianId: string;
	currentUserId: string | null;
};

export async function create({
	name,
	email,
	title,
	body,
	politicianId,
	currentUserId
}: CreateQuestion) {
	const created = await db.transaction(async (tx) => {
		// questions can only be addressed to currently active politicians that accept questions
		const [politician] = await tx
			.select({ userId: schema.politician.userId, fractionId: schema.politician.fractionId })
			.from(schema.politician)
			.where(
				and(
					eq(schema.politician.id, politicianId),
					eq(schema.politician.isActive, true),
					eq(schema.politician.acceptsQuestions, true)
				)
			)
			.limit(1);

		if (!politician) return { error: 'unknown-politician' as const };

		let userId = currentUserId;

		// non-signed-in asker: find *or* create a user by email
		if (!userId) {
			const [existing] = await tx
				.select({ id: schema.user.id, role: schema.user.role })
				.from(schema.user)
				.where(eq(schema.user.email, email))
				.limit(1);

			if (!hasPermission(existing, { question: ['ask'] })) {
				// user exists for email but is not allowed to ask questions, so error
				return { error: 'forbidden-asker' as const };
			} else if (existing) {
				// existing users should have been forced to login on the gegevens page
				return { error: 'user should have been logged in' };
			} else {
				// user doesn't exist for email, so create a new user
				userId = crypto.randomUUID();
				await tx.insert(schema.user).values({ id: userId, name, email, tAndCAccepted: new Date() });
			}
		}

		const slug = await slugifyUniqueQuestion(tx, title);

		const questionId = crypto.randomUUID();

		await tx.insert(schema.question).values({
			id: questionId,
			userId,
			title,
			slug,
			assigneeId: politician.userId,
			assigneeFractionId: politician.fractionId,
			body,
			// signed-in askers are verified immediately, otherwise we need to confirm authorship via e-mail link
			verifiedAt: currentUserId ? new Date() : null
		});

		return { id: questionId, title, slug, userId, assigneeId: politician.userId };
	});

	if ('error' in created) return created;

	// the asker is verified, so the receipt goes out now; an unverified asker gets theirs
	// once they claim the question
	if (currentUserId) await sendConfirmationMail(created);

	return { slug: created.slug };
}

export async function getStatus(questionId: string) {
	const result = await db
		.select({ status: schema.question.status })
		.from(schema.question)
		.where(eq(schema.question.id, questionId));

	return result[0].status;
}

export async function getQuestion(questionId: string) {
	const result = await db.select().from(schema.question).where(eq(schema.question.id, questionId));

	return result[0];
}

export async function getQuestionBySlug(questionSlug: string) {
	const result = await db
		.select()
		.from(schema.question)
		.where(eq(schema.question.slug, questionSlug));

	return result[0];
}

export const getEmailToken = async (questionId: string) => {
	const result = await db
		.select({ emailToken: schema.question.emailToken })
		.from(schema.question)
		.where(eq(schema.question.id, questionId));

	return result[0].emailToken;
};

export async function updatePolitician(
	questionId: string,
	userId: string,
	fractionId: string,
	tx?: Transaction
) {
	const [question] = await (tx ?? db)
		.update(schema.question)
		.set({ assigneeId: userId, assigneeFractionId: fractionId, referenceDate: new Date() })
		.where(eq(schema.question.id, questionId))
		.returning();

	return question;
}

export async function pendingConfirmation(slug: string, userId: string) {
	const [question] = await db
		.select({ verifiedAt: schema.question.verifiedAt })
		.from(schema.question)
		.where(and(eq(schema.question.slug, slug), eq(schema.question.userId, userId)))
		.limit(1);

	if (!question) return null; // not the owner / no such question

	return question.verifiedAt === null;
}

export async function claimQuestion(slug: string, userId: string) {
	const claim = await db.transaction(async (tx) => {
		const [question] = await tx
			.select({
				id: schema.question.id,
				title: schema.question.title,
				slug: schema.question.slug,
				userId: schema.question.userId,
				assigneeId: schema.question.assigneeId,
				verifiedAt: schema.question.verifiedAt
			})
			.from(schema.question)
			.where(and(eq(schema.question.slug, slug), eq(schema.question.userId, userId)))
			.limit(1)
			// the lock makes a double-submitted confirmation wait instead of mailing twice
			.for('update');

		if (!question) return { owned: false, verified: null }; // not the owner / no such question

		// already claimed, so the receipt went out earlier and re-confirming changes nothing
		if (question.verifiedAt) return { owned: true, verified: null };

		await tx
			.update(schema.question)
			.set({ verifiedAt: new Date() })
			.where(eq(schema.question.id, question.id));

		return { owned: true, verified: question };
	});

	// only the claim that verified the question sends the receipt, once the row is committed
	if (claim.verified) await sendConfirmationMail(claim.verified);

	return claim.owned;
}

export async function disownQuestion(slug: string, userId: string) {
	const disowned = await db
		.delete(schema.question)
		.where(
			and(
				eq(schema.question.slug, slug),
				eq(schema.question.userId, userId),
				isNull(schema.question.verifiedAt)
			)
		)
		.returning({ id: schema.question.id });

	return disowned.length > 0;
}

export const questionsToRemove = async(reminderDate: Date) => {
	const questions = await db
		.select({
			id: schema.question.id
		})
		.from(schema.question)
		.where(
			and(
				eq(schema.question.status, 'pending-wrong-politician'),
				lt(schema.question.askerRemindedAt, reminderDate)
			)
		);

	return questions;
};

// Remove questions
// 	- for which a different politician was proposed and the Asker has not responded after the reminder was sent
export const removeQuestions = async () => {
	const reminderDate = new Date(Date.now() - REMOVE_QUESTION_AFTER_WEEKS * 7 * DAY_MS);
	const questions = await questionsToRemove(reminderDate);

	console.info(
		`${formatDateTime(new Date())} Deleting ${questions.length} questions because askers did not respond to proposed politician change`
	);

	const question_ids = questions.map(q => q.id);

	await db.transaction(async (tx) => {
		await tx
			.delete(schema.moderationAction)
			.where(
				inArray(schema.moderationAction.questionId, question_ids)
			);

		await tx
			.delete(schema.question)
			.where(
				inArray(schema.question.id, question_ids)
			);
	});
};