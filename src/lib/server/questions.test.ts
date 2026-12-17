import { beforeEach, describe, expect, test, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '$lib/server/db';
import {
	createAdmin,
	createModerator,
	createPolitician,
	createQuestionAndUsers,
	createUser,
	getQuestionBySlug,
	testMailText
} from '$lib/test-utils';
import { between, createQuestion, overdueDateAsker, timeDiff } from '$e2e/test-utils';
import { DAY_MS, REMOVE_QUESTION_AFTER_WEEKS } from '$lib/general';
import { follow } from './follows';
import { createQuestionPendingWrongPolitician } from './reminders.test';
import { claimQuestion, create, disownQuestion, forSlugPage, getQuestion, listForPolitician, pendingConfirmation, questionsToRemove, relatedTo, removeQuestions, similarForFraction, updatePolitician } from './questions';
import { moderateQuestion } from './moderation';

const testEnv = vi.hoisted(() => ({
	DIVERSION_EMAIL: '',
	EMAIL_DOMAIN: 'test.example',
	ORIGIN: 'https://test.example'
}));

vi.mock('$env/dynamic/private', () => ({ env: testEnv }));

async function insertQuestion(
	asker: typeof schema.user.$inferInsert,
	politician: typeof schema.user.$inferInsert,
	overrides: Partial<typeof schema.question.$inferInsert> = {}
) {
	return createQuestion(asker, politician, { status: 'approved', ...overrides });
}

async function getMails(questionId: string) {
	return db.select().from(schema.outbox).where(eq(schema.outbox.questionId, questionId));
}

beforeEach(async () => {
	await db.transaction(async (tx) => {
		await tx.delete(schema.moderationAction);
		await tx.delete(schema.inbox);
		await tx.delete(schema.question);
		await tx.delete(schema.user);
		await tx.delete(schema.fraction);
	});
});

describe('create', () => {
	const questionInput = {
		name: 'Vera Vraagsteller',
		email: 'vera@test.example',
		title: 'Wat vindt u van de toeslagen?',
		body: 'Graag een toelichting.'
	} as const;

	test('creates an immediately verified question for a signed-in asker', async () => {
		const { politician, politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');

		const result = await create({
			...questionInput,
			politicianId: politician.id,
			currentUserId: asker.id
		});

		expect(result).toEqual({ slug: 'wat-vindt-u-van-de-toeslagen' });
		const question = await getQuestionBySlug('wat-vindt-u-van-de-toeslagen');
		expect(question).toMatchObject({
			userId: asker.id,
			assigneeId: politicianUser.id,
			assigneeFractionId: politician.fractionId,
			status: 'pending'
		});
		expect(question.verifiedAt).not.toBeNull();
	});

	test('confirms a signed-in asker’s question by mail right away', async () => {
		const { politician } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');

		await create({
			...questionInput,
			politicianId: politician.id,
			currentUserId: asker.id
		});

		const question = await getQuestionBySlug('wat-vindt-u-van-de-toeslagen');
		const mails = await getMails(question.id);
		expect(mails).toHaveLength(1);
		expect(mails[0]).toMatchObject({
			kind: 'question-confirmation',
			recipient: asker.email,
			status: 'sent'
		});
		testMailText(mails[0].body, question.title);
		testMailText(mails[0].body, `${testEnv.ORIGIN}/vragen/${question.slug}`);
	});

	test('holds back the confirmation until an unverified asker claims the question', async () => {
		const { politician } = await createPolitician();

		await create({
			...questionInput,
			politicianId: politician.id,
			currentUserId: null
		});

		const question = await getQuestionBySlug('wat-vindt-u-van-de-toeslagen');
		expect(await getMails(question.id)).toHaveLength(0);
	});

	test('rejects a question addressed to an inactive politician', async () => {
		const { politician } = await createPolitician('Jan Jansen', { isActive: false });
		const asker = await createUser('Vera Vraagsteller');

		const result = await create({
			...questionInput,
			politicianId: politician.id,
			currentUserId: asker.id
		});

		expect(result).toEqual({ error: 'unknown-politician' });
		expect(await db.select().from(schema.question)).toHaveLength(0);
	});

	test('creates a new user and an unverified question for an unknown email', async () => {
		const { politician } = await createPolitician();
		const email = `nieuw-${crypto.randomUUID()}@test.example`;

		const result = await create({
			...questionInput,
			email,
			politicianId: politician.id,
			currentUserId: null
		});

		expect(result).toEqual({ slug: 'wat-vindt-u-van-de-toeslagen' });
		const [createdUser] = await db.select().from(schema.user).where(eq(schema.user.email, email));
		expect(createdUser).toMatchObject({ name: 'Vera Vraagsteller', emailVerified: false });
		const question = await getQuestionBySlug('wat-vindt-u-van-de-toeslagen');
		expect(question.userId).toBe(createdUser.id);
		expect(question.verifiedAt).toBeNull();
		expect(question.status).toBe('pending');
	});

	test('does not allow to link the question to an existing user when not logged in', async () => {
		const { politician } = await createPolitician();
		const existing = await createUser('Bestaande Gebruiker');

		const result = await create({
			...questionInput,
			email: existing.email,
			politicianId: politician.id,
			currentUserId: null
		});

		expect(result).toEqual({ error: 'user should have been logged in' });
		const question = await getQuestionBySlug('wat-vindt-u-van-de-toeslagen');
		expect(question).toBeUndefined();
	});

	test('refuses an email belonging to a politician', async () => {
		const { politician, politicianUser } = await createPolitician();

		const result = await create({
			...questionInput,
			email: politicianUser.email,
			politicianId: politician.id,
			currentUserId: null
		});

		expect(result).toEqual({ error: 'forbidden-asker' });
		expect(await db.select().from(schema.question)).toHaveLength(0);
	});

	test('deduplicates slugs with a numeric suffix', async () => {
		const { politician } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const input = { ...questionInput, politicianId: politician.id, currentUserId: asker.id };

		const first = await create(input);
		const second = await create(input);
		const third = await create(input);

		expect(first).toEqual({ slug: 'wat-vindt-u-van-de-toeslagen' });
		expect(second).toEqual({ slug: 'wat-vindt-u-van-de-toeslagen-2' });
		expect(third).toEqual({ slug: 'wat-vindt-u-van-de-toeslagen-3' });
	});

	test('never hands out a reserved slug', async () => {
		const { politician } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');

		const result = await create({
			...questionInput,
			title: 'Stellen',
			politicianId: politician.id,
			currentUserId: asker.id
		});

		expect(result).toEqual({ slug: 'stellen-2' });
	});
});

describe('updating', () => {
	test('updates the referenceDate', async () => {
		const start = new Date((new Date()).getTime() - 20 * DAY_MS);
		const { question } = await createQuestionAndUsers({ referenceDate: start, createdAt: start});
		const { politician, politicianUser } = await createPolitician();

		expect(timeDiff(question.referenceDate, start)).toBeLessThan(100);

		await updatePolitician(question.id, politicianUser.id, politician.fractionId)

		const stored = await getQuestion(question.id);
		expect(timeDiff(stored.referenceDate, new Date())).toBeLessThan(100);
	});
});

describe('term matching', () => {
	test('finds every question that shares a subject word', async () => {
		const { politician, politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const inFraction = { assigneeFractionId: politician.fractionId };

		const shared = await insertQuestion(asker, politicianUser, {
			title: 'Moeten de toeslagen worden afgeschaft?',
			...inFraction
		});
		await insertQuestion(asker, politicianUser, {
			title: 'Hoe staat het met de dijkverzwaring?',
			...inFraction
		});

		const similar = await similarForFraction('toeslagen', politician.id, 3);

		expect(similar.map((row) => row.slug)).toEqual([shared.slug]);
	});

	test('relates a compound subject to its bare parts', async () => {
		const { politician, politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');

		const bareParts = await insertQuestion(asker, politicianUser, {
			title: 'Hoeveel stikstof mag er nog worden uitgestoten?',
			assigneeFractionId: politician.fractionId
		});

		const similar = await similarForFraction(
			'Wat is uw plan voor de stikstofcrisis?',
			politician.id,
			3
		);

		expect(similar.map((row) => row.slug)).toEqual([bareParts.slug]);
	});

	test('shows nothing that is not published yet', async () => {
		const { politician, politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const inFraction = { assigneeFractionId: politician.fractionId };

		await insertQuestion(asker, politicianUser, {
			title: 'Moeten de toeslagen worden afgeschaft?',
			status: 'pending',
			...inFraction
		});
		await insertQuestion(asker, politicianUser, {
			title: 'Zijn de toeslagen eerlijk verdeeld?',
			status: 'rejected',
			...inFraction
		});

		expect(await similarForFraction('toeslagen', politician.id, 3)).toEqual([]);
	});

	test('hands back no more questions than asked for', async () => {
		const { politician, politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const inFraction = { assigneeFractionId: politician.fractionId };

		await insertQuestion(asker, politicianUser, {
			title: 'Moeten de toeslagen worden afgeschaft?',
			...inFraction
		});
		await insertQuestion(asker, politicianUser, {
			title: 'Zijn de toeslagen eerlijk verdeeld?',
			...inFraction
		});

		expect(await similarForFraction('toeslagen', politician.id, 1)).toHaveLength(1);
	});
});

describe('relatedTo', () => {
	test('takes its words from the body too, and never returns the question itself', async () => {
		const { politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');

		const source = await insertQuestion(asker, politicianUser, {
			title: 'Hoe kijkt u hiernaar?',
			body: 'De toeslagen lopen achter.'
		});
		const sharesBody = await insertQuestion(asker, politicianUser, {
			title: 'Moeten de toeslagen worden afgeschaft?',
			body: 'Wat is uw standpunt?'
		});

		const related = await relatedTo(source.slug, 3);

		expect(related.map((row) => row.slug)).toEqual([sharesBody.slug]);
	});
});

describe('similarForFraction', () => {
	test('never leaves the fraction of the chosen Kamerlid', async () => {
		const own = await createPolitician();
		const other = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');

		const ours = await insertQuestion(asker, own.politicianUser, {
			title: 'Moeten de toeslagen worden afgeschaft?',
			assigneeFractionId: own.politician.fractionId
		});
		await insertQuestion(asker, other.politicianUser, {
			title: 'Moeten de toeslagen worden afgeschaft?',
			assigneeFractionId: other.politician.fractionId
		});

		const similar = await similarForFraction('toeslagen', own.politician.id, 3);

		expect(similar.map((row) => row.slug)).toEqual([ours.slug]);
	});

	test('answers with nothing for a Kamerlid that cannot be asked', async () => {
		const { politician, politicianUser } = await createPolitician('Jan Jansen', {
			isActive: false
		});
		const asker = await createUser('Vera Vraagsteller');
		await insertQuestion(asker, politicianUser, {
			title: 'Moeten de toeslagen worden afgeschaft?',
			assigneeFractionId: politician.fractionId
		});

		expect(await similarForFraction('toeslagen', politician.id, 3)).toEqual([]);
		expect(await similarForFraction('toeslagen', crypto.randomUUID(), 3)).toEqual([]);
	});

	test('looks nothing up until the text holds a word', async () => {
		const { politician, politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		await insertQuestion(asker, politicianUser, {
			assigneeFractionId: politician.fractionId
		});

		expect(await similarForFraction('  ?  ', politician.id, 3)).toEqual([]);
	});
});

describe('visibility', () => {
	test('listForPolitician hides pending questions', async () => {
		const { politician, politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const approved = await insertQuestion(asker, politicianUser);
		await insertQuestion(asker, politicianUser, { status: 'pending' });

		const list = await listForPolitician(politician.slug, 10, null);

		expect(list.map((row) => row.slug)).toEqual([approved.slug]);
	});

	test('forSlugPage hides an invisible question exactly like a missing one', async () => {
		const { politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const pending = await insertQuestion(asker, politicianUser, { status: 'pending' });

		expect(await forSlugPage(pending.slug, null, null)).toMatchObject({
			question: null,
			answer: null,
			informativeAnswers: []
		});
		expect(await forSlugPage('bestaat-niet', null, null)).toMatchObject({
			question: null,
			answer: null,
			informativeAnswers: []
		});

		const ownerResult = await forSlugPage(pending.slug, asker.id, asker.role);
		expect(ownerResult?.question).toMatchObject({ title: pending.title, status: 'pending' });

		const moderator = await createModerator('Mo Moderator');
		const moderatorResult = await forSlugPage(pending.slug, moderator.id, moderator.role);
		expect(moderatorResult?.question).toMatchObject({ title: pending.title, status: 'pending' });

		const admin = await createAdmin('Ad Admin');
		const adminResult = await forSlugPage(pending.slug, admin.id, admin.role);
		expect(adminResult?.question).toMatchObject({ title: pending.title, status: 'pending' });
	});

	test('bySlug hides a pending answer from everyone but its author', async () => {
		const { politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const user = await createUser('Karel Vraagsteller');
		const question = await insertQuestion(asker, politicianUser);
		await db.insert(schema.answer).values({
			id: crypto.randomUUID(),
			questionId: question.id,
			userId: politicianUser.id,
			body: 'Mijn antwoord.',
			status: 'pending'
		});

		const publicResult = await forSlugPage(question.slug, null, null);
		const userResult = await forSlugPage(question.slug, user.id, user.role);
		const askerResult = await forSlugPage(question.slug, asker.id, asker.role);
		const authorResult = await forSlugPage(question.slug, politicianUser.id, politicianUser.role);

		expect(publicResult?.answer).toBeNull();
		expect(userResult?.answer).toBeNull();
		expect(askerResult?.answer).toBeNull();
		expect(authorResult?.answer).toMatchObject({ body: 'Mijn antwoord.', status: 'pending' });
	});

	test('bySlug hides an informative answer from everyone but its author and asker', async () => {
		const { politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const user = await createUser('Karel Vraagsteller');
		const question = await insertQuestion(asker, politicianUser);
		await db.insert(schema.answer).values({
			id: crypto.randomUUID(),
			questionId: question.id,
			userId: politicianUser.id,
			body: 'Mijn antwoord.',
			status: 'update-asker'
		});

		const publicResult = await forSlugPage(question.slug, null, null);
		const userResult = await forSlugPage(question.slug, user.id, user.role);
		const askerResult = await forSlugPage(question.slug, asker.id, asker.role);
		const authorResult = await forSlugPage(question.slug, politicianUser.id, politicianUser.role);

		expect(publicResult?.informativeAnswers).toStrictEqual([]);
		expect(userResult?.informativeAnswers).toStrictEqual([]);
		expect(askerResult?.informativeAnswers).toMatchObject([
			{ body: 'Mijn antwoord.', status: 'update-asker' }
		]);
		expect(authorResult?.informativeAnswers).toMatchObject([
			{ body: 'Mijn antwoord.', status: 'update-asker' }
		]);
	});
});

describe('question ownership', () => {
	test('pendingConfirmation reports the verification state only to the owner', async () => {
		const { politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const unverified = await insertQuestion(asker, politicianUser, { verifiedAt: null });
		const verified = await insertQuestion(asker, politicianUser);

		expect(await pendingConfirmation(unverified.slug, asker.id)).toBe(true);
		expect(await pendingConfirmation(verified.slug, asker.id)).toBe(false);
		expect(await pendingConfirmation(unverified.slug, politicianUser.id)).toBeNull();
	});

	test('claimQuestion verifies only the owner’s unverified question', async () => {
		const { politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const question = await insertQuestion(asker, politicianUser, { verifiedAt: null });

		await claimQuestion(question.slug, politicianUser.id);
		expect((await getQuestionBySlug(question.slug)).verifiedAt).toBeNull();

		await claimQuestion(question.slug, asker.id);
		expect((await getQuestionBySlug(question.slug)).verifiedAt).not.toBeNull();
	});

	test('claimQuestion confirms by mail once', async () => {
		const { politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const question = await insertQuestion(asker, politicianUser, { verifiedAt: null });

		await claimQuestion(question.slug, asker.id);
		await claimQuestion(question.slug, asker.id);

		const mails = await getMails(question.id);
		expect(mails).toHaveLength(1);
		expect(mails[0]).toMatchObject({
			kind: 'question-confirmation',
			recipient: asker.email,
			status: 'sent'
		});
		testMailText(mails[0].body, question.title);
	});

	test('disownQuestion deletes only the owner’s unverified question', async () => {
		const { politicianUser } = await createPolitician();
		const asker = await createUser('Vera Vraagsteller');
		const unverified = await insertQuestion(asker, politicianUser, { verifiedAt: null });
		const verified = await insertQuestion(asker, politicianUser);

		await disownQuestion(unverified.slug, politicianUser.id);
		expect(await getQuestionBySlug(unverified.slug)).toBeDefined();

		await disownQuestion(unverified.slug, asker.id);
		await disownQuestion(verified.slug, asker.id);
		expect(await getQuestionBySlug(unverified.slug)).toBeUndefined();
		expect(await getQuestionBySlug(verified.slug)).toBeDefined();
	});
});

describe('listForPolitician', async () => {
	test('has information about followers', async () => {
		const { politician, politicianUser } = await createPolitician();
		const askerA = await createUser('Vera1 Vraagsteller1');
		const askerB = await createUser('Vera2 Vraagsteller2');
		const approved1 = await insertQuestion(askerA, politicianUser);
		const approved2 = await insertQuestion(askerA, politicianUser);
		await follow(approved1.slug, askerB.id);

		const anonymous = await listForPolitician(politician.slug, 10, null);
		expect(anonymous).toMatchObject([
			{slug: approved2.slug, isAsker: false, followers: null},
			{slug: approved1.slug, isAsker: false, followers: { followers: 1, isFollowing: false }}
		]);

		const owner = await listForPolitician(politician.slug, 10, askerA.id);
		expect(owner).toMatchObject([
			{slug: approved2.slug, isAsker: true, followers: null},
			{slug: approved1.slug, isAsker: true, followers: { followers: 1, isFollowing: false }}
		]);

		const otherUser = await listForPolitician(politician.slug, 10, askerB.id);
		expect(otherUser).toMatchObject([
			{slug: approved2.slug, isAsker: false, followers: null},
			{slug: approved1.slug, isAsker: false, followers: { followers: 1, isFollowing: true }}
		]);
	});
});

describe('removing questions', () => {
	const days = REMOVE_QUESTION_AFTER_WEEKS * 7;

	function ancientDate() {
		const ms = between((days + 4) * DAY_MS, (days + 2) * DAY_MS);
		return new Date(new Date().getTime() - ms);
	}

	function nonAncientDate() {
		const ms = between((days - 4) * DAY_MS, (days - 2) * DAY_MS);
		return new Date(new Date().getTime() - ms);
	}

	const reminderDate = () => {
		return new Date(Date.now() - REMOVE_QUESTION_AFTER_WEEKS * 7 * DAY_MS);
	}

	test('returns pending questions for which a reminder was sent long ago', async () => {
		const overdueDate = overdueDateAsker();

		const question1 = await createQuestionPendingWrongPolitician({
			askerRemindedAt: ancientDate(),
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});
		await createQuestionPendingWrongPolitician({
			askerRemindedAt: nonAncientDate(),
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});
		const question3 = await createQuestionPendingWrongPolitician({
			askerRemindedAt: ancientDate(),
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});

		const questions = await questionsToRemove(reminderDate());
		expect(questions.length).toEqual(2);
		expect(questions).toMatchObject([{id: question1.id}, {id: question3.id}]);
	});

	test('does not return approved questions for which a reminder was sent long ago', async () => {
		const overdueDate = overdueDateAsker();

		const question1 = await createQuestionPendingWrongPolitician({
			askerRemindedAt: ancientDate(),
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});
		await db.update(schema.question).set({ status: 'approved' }).where(eq(schema.question.id, question1.id));

		const question2 = await createQuestionPendingWrongPolitician({
			askerRemindedAt: ancientDate(),
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});

		const questions = await questionsToRemove(reminderDate());
		expect(questions.length).toEqual(1);
		expect(questions).toMatchObject([{id: question2.id}]);
	})

	test('removes questions and related rows in tables', async () => {
		// question, moderationAction, outbox
		const overdueDate = overdueDateAsker();

		// No reminder sent yet
		await createQuestionPendingWrongPolitician({
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});
		// Reminder sent more than REMOVE_QUESTION_AFTER_WEEKS weeks ago
		const question2 = await createQuestionPendingWrongPolitician({
			askerRemindedAt: ancientDate(),
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});
		// Reminder sent less than REMOVE_QUESTION_AFTER_WEEKS weeks ago
		await createQuestionPendingWrongPolitician({
			askerRemindedAt: nonAncientDate(),
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});
		// Reminder sent more than REMOVE_QUESTION_AFTER_WEEKS weeks ago
		await createQuestionPendingWrongPolitician({
			askerRemindedAt: ancientDate(),
			createdAtQuestion: overdueDate,
			createdAtAction: overdueDate
		});

		// Create outbox entry; use moderateQuestion to do that
		const moderator = await createUser('Mo Moderator');
		const { politician: otherPolitician, politicianUser } = (await createPolitician('Other Politician'));
		await moderateQuestion({
			questionId: question2.id,
			moderatorId: moderator.id,
			action: 'pending-wrong-politician',
			proposedPolitician: { ...otherPolitician, name: politicianUser.name }
		});
	  // askerRemindedAt is set to null inside moderateQuestion so set it back
		await db.update(schema.question).set({ askerRemindedAt: ancientDate() }).where(eq(schema.question.id, question2.id));

	  // test number of entries before
		expect(await db.$count(schema.question)).toEqual(4);
		expect(await db.$count(schema.moderationAction)).toEqual(5);
		expect(await db.$count(schema.outbox)).toEqual(1);

		await removeQuestions();

		expect(await db.$count(schema.question)).toEqual(2);
		expect(await db.$count(schema.moderationAction)).toEqual(2);
		expect(await db.$count(schema.outbox)).toEqual(0);
	});
});
