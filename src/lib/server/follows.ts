import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { db, schema } from '$lib/server/db';
import { cardColumns, getQuestionBySlug, latestAnswer, nestAnswer, nestFollow } from '$lib/server/questions';
import { politicianUser } from './general';

export async function countForQuestionslug(questionSlug: string, viewerId: string | null) {
	const question = await getQuestionBySlug(questionSlug);
	return countForQuestion(question.id, viewerId);
}

export async function countForQuestion(questionId: string, viewerId: string | null) {
	const [state] = await db
		.select({
			followers: count(),
			isFollowing: sql<boolean>`coalesce(bool_or(${schema.questionFollow.userId} = ${viewerId}), false)`
		})
		.from(schema.questionFollow)
		.where(eq(schema.questionFollow.questionId, questionId));

	return {
		followers: state.followers + 1, // because asker is also follower
		isFollowing: state.isFollowing
	};
}

export function follow(slug: string, userId: string) {
	return db.transaction(async (tx) => {
		const [question] = await tx
			.select({ id: schema.question.id, userId: schema.question.userId, status: schema.question.status })
			.from(schema.question)
			.where(and(eq(schema.question.slug, slug), inArray(schema.question.status, ['approved', 'answered'])))
			.limit(1);

		// unknown or not published, which is indistinguishable from the outside on purpose
		if (!question) return { error: 'unknown-question' as const };

		// the asker is mailed anyway, so they never follow their own question
		if (question.userId === userId) return { error: 'own-question' as const };

		// after a question is answered the followers are frozen
		if (question.status === 'answered') return { error: 'already-answered' as const };

		await tx
			.insert(schema.questionFollow)
			.values({ id: crypto.randomUUID(), questionId: question.id, userId })
			.onConflictDoNothing();

		return { followed: true as const };
	});
}

export async function unfollow(slug: string, userId: string) {
	return db.transaction(async (tx) => {
		const [question] = await tx
			.select({ id: schema.question.id, userId: schema.question.userId, status: schema.question.status })
			.from(schema.question)
			.where(and(eq(schema.question.slug, slug), inArray(schema.question.status, ['approved', 'answered'])))
			.limit(1);

		// after a question is answered the followers are frozen
		if (question.status === 'answered') return { error: 'already-answered' as const };

		const removed = await db
			.delete(schema.questionFollow)
			.where(
				and(
					eq(schema.questionFollow.userId, userId),
					eq(schema.questionFollow.questionId, question.id)
				)
			)
			.returning({ id: schema.questionFollow.id });

		return { unfollowed: removed.length > 0 };
	});
}

export async function getFollowersInformation(questionIds: string[], viewerId: string | null) {
	const followersInformation = await db
		.select({
			followers: count(),
			questionId: schema.questionFollow.questionId,
			isFollowing: sql<boolean>`coalesce(bool_or(${schema.questionFollow.userId} = ${viewerId}), false)`
		})
	.from(schema.questionFollow)
	.where(inArray(schema.questionFollow.questionId, questionIds))
	.groupBy(schema.questionFollow.questionId);

	return followersInformation;
}

export async function listForUser(userId: string) {
	const rows = await db
		.select({
			...cardColumns,
			questionId: schema.question.id,
			isAsker: sql<boolean>`false`,
			followers: sql<number>`null`
		})
		.from(schema.questionFollow)
		.innerJoin(schema.question, eq(schema.questionFollow.questionId, schema.question.id))
		.innerJoin(schema.user, eq(schema.question.userId, schema.user.id))
		.innerJoin(politicianUser, eq(schema.question.assigneeId, politicianUser.id))
		.innerJoin(schema.politician, eq(schema.question.assigneeId, schema.politician.userId))
		.leftJoin(schema.fraction, eq(schema.question.assigneeFractionId, schema.fraction.id))
		.leftJoin(schema.answer, latestAnswer(null))
		.where(and(eq(schema.questionFollow.userId, userId), inArray(schema.question.status, ['approved', 'answered'])))
		.orderBy(desc(schema.questionFollow.createdAt));

	const questionIds = rows.map(row => row.questionId);
	const followers = await getFollowersInformation(questionIds, userId);

	return nestFollow(nestAnswer(rows), followers);
}
