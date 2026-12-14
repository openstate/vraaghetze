import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '$lib/server/db';
import * as moderation from './moderation';
import {
	createPolitician,
	createQuestionAndUsers,
	createUser,
	getAnswer,
	getAnswerAudit,
	getQuestion
} from '$lib/test-utils';
import { createAnswer, getLastModerationActionForQuestion, timeDiff } from '$e2e/test-utils';
import { DAY_MS, SEND_ASKER_REMINDER_AFTER_DAYS } from '$lib/general';

const testEnv = vi.hoisted(() => ({
	DIVERSION_EMAIL: '',
	EMAIL_DOMAIN: 'test.example',
	ORIGIN: 'https://test.example',
	MASTODON_INSTANCE: '',
	MASTODON_ACCESS_TOKEN: '',
	BLUESKY_IDENTIFIER: '',
	BLUESKY_APP_PASSWORD: ''
}));

vi.mock('$env/dynamic/private', () => ({ env: testEnv }));

async function getEnqueuedMails(questionId: string) {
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

afterEach(() => {
	testEnv.DIVERSION_EMAIL = '';
	testEnv.MASTODON_INSTANCE = '';
	testEnv.MASTODON_ACCESS_TOKEN = '';
	testEnv.BLUESKY_IDENTIFIER = '';
	testEnv.BLUESKY_APP_PASSWORD = '';
});

async function getSocialPosts(questionId: string) {
	const rows = await db
		.select({ post: schema.socialOutbox })
		.from(schema.socialOutbox)
		.innerJoin(schema.answer, eq(schema.socialOutbox.answerId, schema.answer.id))
		.where(eq(schema.answer.questionId, questionId));
	return rows.map((row) => row.post);
}

function configureSocialNetworks() {
	testEnv.MASTODON_INSTANCE = 'https://mastodon.test';
	testEnv.MASTODON_ACCESS_TOKEN = 'token';
	testEnv.BLUESKY_IDENTIFIER = 'vraaghetze.test';
	testEnv.BLUESKY_APP_PASSWORD = 'password';
}

describe('listQuestionQueue', () => {
	test('lists only verified pending questions, oldest first', async () => {
		const older = await createQuestionAndUsers({ createdAt: new Date('2026-07-01') });
		const newer = await createQuestionAndUsers({ createdAt: new Date('2026-07-10') });
		await createQuestionAndUsers({ verifiedAt: null });
		await createQuestionAndUsers({ status: 'approved' });
		await createQuestionAndUsers({ status: 'rejected' });

		const queue = await moderation.listQuestionQueue();

		expect(queue.map((row) => row.question.id)).toEqual([older.question.id, newer.question.id]);
	});
});

describe('listAnswerQueue', () => {
	test('lists only pending answers, oldest first', async () => {
		const { question, asker, politicianUser } = await createQuestionAndUsers({ status: 'approved' });
		const older = await createAnswer(question, politicianUser.email, { createdAt: new Date('2026-07-01') });
		const newer = await createAnswer(question, politicianUser.email, { createdAt: new Date('2026-07-10') });
		await createAnswer(question, politicianUser.email, { status: 'approved' });
		await createAnswer(question, politicianUser.email, { status: 'rejected' });

		const queue = await moderation.listAnswerQueue();

		expect(queue.map((row) => row.answer.id)).toEqual([older.id, newer.id]);
		expect(queue[0]).toMatchObject({
			answer: {
				body: 'Mijn antwoord op uw vraag.',
				questionTitle: question.title,
				questionBody: question.body,
				questionSlug: question.slug,
				authorName: asker.name,
				politicianName: 'Jan Jansen'
			}
		});
	});
});

describe('countQueues', () => {
	test('counts what is waiting in both queues', async () => {
		await createQuestionAndUsers();
		const { question, politicianUser } = await createQuestionAndUsers();
		await createQuestionAndUsers({ verifiedAt: null });
		await createQuestionAndUsers({ status: 'approved' });

		await createAnswer(question, politicianUser.email);
		await createAnswer(question, politicianUser.email);
		await createAnswer(question, politicianUser.email, { status: 'approved' });

		expect(await moderation.countQueues()).toEqual({ questions: 1, answers: 2 });
	});
});

describe('moderateAnswer', () => {
	test('approves an answer and notifies the asker and the followers', async () => {
		const {
			question,
			asker,
			politicianUser
		} = await createQuestionAndUsers({ status: 'approved' });
		const answer = await createAnswer(question, politicianUser.email);
		const moderator = await createUser('Mo Moderator');
		const follower = await createUser('Fatima Volger');

		await db
			.insert(schema.questionFollow)
			.values({ id: crypto.randomUUID(), questionId: question.id, userId: follower.id });

		const result = await moderation.moderateAnswer({
			answerId: answer.id,
			moderatorId: moderator.id,
			action: 'approved'
		});

		expect(result).toEqual({ action: 'approved' });
		expect((await getAnswer(answer.id)).status).toBe('approved');
		expect((await getQuestion(question.id)).status).toBe('answered');

		expect(await getAnswerAudit(answer.id)).toMatchObject([
			{ moderatorId: moderator.id, action: 'approved', note: null, questionId: null }
		]);

		const mails = await getEnqueuedMails(question.id);
		expect(mails).toHaveLength(2);
		const askerMail = mails.find((mail) => mail.kind === 'answer-notification');
		expect(askerMail).toMatchObject({
			recipient: asker.email,
			subject: 'Je vraag op VraagHetZe is beantwoord'
		});
		expect(askerMail?.body).toContain(politicianUser.name);
		expect(mails.find((mail) => mail.kind === 'follow-notification')).toMatchObject({
			recipient: follower.email,
			subject: 'Een vraag die je volgt is beantwoord'
		});
	});

	test('ignores an answer without mailing anyone', async () => {
		const { question, politicianUser } = await createQuestionAndUsers({ status: 'approved' });
		const answer = await createAnswer(question, politicianUser.email);
		const moderator = await createUser('Mo Moderator');

		const result = await moderation.moderateAnswer({
			answerId: answer.id,
			moderatorId: moderator.id,
			action: 'rejected'
		});

		expect(result).toEqual({ action: 'rejected' });
		expect((await getAnswer(answer.id)).status).toBe('rejected');
		expect((await getQuestion(question.id)).status).toBe('approved');
		expect(await getAnswerAudit(answer.id)).toHaveLength(1);
		expect(await getEnqueuedMails(question.id)).toHaveLength(0);
	});

	test('ignores the other waiting answers when one is approved', async () => {
		const { question, politicianUser } = await createQuestionAndUsers({ status: 'approved' });
		const automatic = await createAnswer(question, politicianUser.email, { body: 'Ik ben afwezig tot 1 september.' });
		const real = await createAnswer(question, politicianUser.email);
		const moderator = await createUser('Mo Moderator');

		await moderation.moderateAnswer({
			answerId: real.id,
			moderatorId: moderator.id,
			action: 'approved'
		});

		expect((await getAnswer(automatic.id)).status).toBe('rejected');
		expect((await getQuestion(question.id)).status).toBe('answered');
		expect(await getAnswerAudit(automatic.id)).toMatchObject([
			{ moderatorId: moderator.id, action: 'rejected' }
		]);
		expect(await moderation.listAnswerQueue()).toHaveLength(0);
	});

	test('treats a second moderation of the same answer as already handled', async () => {
		const { question, politicianUser } = await createQuestionAndUsers({ status: 'approved' });
		const answer = await createAnswer(question, politicianUser.email);
		const moderator = await createUser('Mo Moderator');

		const first = await moderation.moderateAnswer({
			answerId: answer.id,
			moderatorId: moderator.id,
			action: 'approved'
		});
		const second = await moderation.moderateAnswer({
			answerId: answer.id,
			moderatorId: moderator.id,
			action: 'rejected'
		});

		expect(first).toEqual({ action: 'approved' });
		expect(second).toEqual({ error: 'already-handled' });
		expect((await getAnswer(answer.id)).status).toBe('approved');
		expect((await getQuestion(question.id)).status).toBe('answered');
		expect(await getAnswerAudit(answer.id)).toHaveLength(1);
		expect(await getEnqueuedMails(question.id)).toHaveLength(1);
	});

	test('queues a post with a link to the answer on Mastodon and Bluesky', async () => {
		configureSocialNetworks();
		const { question, politicianUser } = await createQuestionAndUsers({ status: 'approved' });
		const answer = await createAnswer(question, politicianUser.email);
		const moderator = await createUser('Mo Moderator');

		await moderation.moderateAnswer({
			answerId: answer.id,
			moderatorId: moderator.id,
			action: 'approved'
		});

		const posts = await getSocialPosts(question.id);
		expect(posts.map((post) => post.network).sort()).toEqual(['bluesky', 'mastodon']);
		for (const post of posts) {
			expect(post).toMatchObject({
				answerId: answer.id,
				status: 'queued',
				url: `https://test.example/vragen/${question.slug}`
			});
			expect(post.text).toContain(politicianUser.name);
			expect(post.text).toMatch(/\(.+\) heeft een vraag beantwoord/);
		}
		// Mastodon gets the link in the text, Bluesky as a link card below the post
		const byNetwork = Object.fromEntries(posts.map((post) => [post.network, post.text]));
		expect(byNetwork.mastodon).toContain(`https://test.example/vragen/${question.slug}`);
		expect(byNetwork.bluesky).not.toContain('https://');
	});

	test('queues posts only for the configured networks', async () => {
		testEnv.MASTODON_INSTANCE = 'https://mastodon.test';
		testEnv.MASTODON_ACCESS_TOKEN = 'token';
		const { question, politicianUser } = await createQuestionAndUsers({ status: 'approved' });
		const answer = await createAnswer(question, politicianUser.email);
		const moderator = await createUser('Mo Moderator');

		await moderation.moderateAnswer({
			answerId: answer.id,
			moderatorId: moderator.id,
			action: 'approved'
		});

		expect((await getSocialPosts(question.id)).map((post) => post.network)).toEqual(['mastodon']);
	});

	test('does not post an answer that is not approved', async () => {
		configureSocialNetworks();
		const { question, politicianUser } = await createQuestionAndUsers({ status: 'approved' });
		const rejected = await createAnswer(question, politicianUser.email);
		const update = await createAnswer(question, politicianUser.email);
		const moderator = await createUser('Mo Moderator');

		await moderation.moderateAnswer({
			answerId: rejected.id,
			moderatorId: moderator.id,
			action: 'rejected'
		});
		await moderation.moderateAnswer({
			answerId: update.id,
			moderatorId: moderator.id,
			action: 'update-asker'
		});

		expect(await getSocialPosts(question.id)).toHaveLength(0);
	});

	test('posts once when the same answer is approved twice', async () => {
		configureSocialNetworks();
		const { question, politicianUser } = await createQuestionAndUsers({ status: 'approved' });
		const answer = await createAnswer(question, politicianUser.email);
		const moderator = await createUser('Mo Moderator');

		await moderation.moderateAnswer({
			answerId: answer.id,
			moderatorId: moderator.id,
			action: 'approved'
		});
		await moderation.moderateAnswer({
			answerId: answer.id,
			moderatorId: moderator.id,
			action: 'approved'
		});

		// one post per network, not two
		expect(await getSocialPosts(question.id)).toHaveLength(2);
	});

	test('accepts an informative answer and notifies the asker', async () => {
		const {
			question,
			asker,
			politicianUser
		} = await createQuestionAndUsers({ status: 'approved' });
		const answer = await createAnswer(question, politicianUser.email);
		const moderator = await createUser('Mo Moderator');
		const follower = await createUser('Fatima Volger');

		await db
			.insert(schema.questionFollow)
			.values({ id: crypto.randomUUID(), questionId: question.id, userId: follower.id });

		const result = await moderation.moderateAnswer({
			answerId: answer.id,
			moderatorId: moderator.id,
			action: 'update-asker'
		});

		expect(result).toEqual({ action: 'update-asker' });
		expect((await getAnswer(answer.id)).status).toBe('update-asker');
		expect((await getQuestion(question.id)).status).toBe('approved');

		expect(await getAnswerAudit(answer.id)).toMatchObject([
			{ moderatorId: moderator.id, action: 'update-asker', note: null, questionId: null }
		]);

		const mails = await getEnqueuedMails(question.id);
		expect(mails).toHaveLength(1);
		const askerMail = mails.find((mail) => mail.kind === 'answer-notification');
		expect(askerMail).toMatchObject({
			recipient: asker.email,
			subject: 'Je vraag op VraagHetZe heeft een update'
		});
		expect(askerMail?.body).toContain(politicianUser.name);
		const followerMail = mails.find((mail) => mail.kind === 'follow-notification');
		expect(followerMail).toBeUndefined();
	});
});

describe('moderateQuestion', () => {
	test('approves a question, mints a reply token and mails both parties', async () => {
		const { question, asker, politicianUser } = await createQuestionAndUsers();
		const moderator = await createUser('Mo Moderator');

		const result = await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'approved',
			note: 'prima vraag'
		});

		expect(result).toMatchObject({ action: 'approved' });
		const stored = await getQuestion(question.id);
		expect(stored.status).toBe('approved');
		expect(stored.emailToken).not.toBeNull();

		const [auditRow] = await db
			.select()
			.from(schema.moderationAction)
			.where(eq(schema.moderationAction.questionId, question.id));
		expect(auditRow).toMatchObject({
			moderatorId: moderator.id,
			action: 'approved',
			note: 'prima vraag'
		});

		const mails = await getEnqueuedMails(question.id);
		expect(mails).toHaveLength(2);
		const politicianMail = mails.find((mail) => mail.kind === 'question-notification');
		expect(politicianMail).toMatchObject({
			recipient: politicianUser.email,
			replyTo: `antwoord+${stored.emailToken}@test.example`
		});
		expect(politicianMail?.body).toContain(question.title);
		const askerMail = mails.find((mail) => mail.kind === 'moderation-notification');
		expect(askerMail).toMatchObject({ recipient: asker.email });
		expect(askerMail?.body).toContain(`${testEnv.ORIGIN}/vragen/${question.slug}`);
	});

	test('diverts the politician mail when DIVERSION_EMAIL is set', async () => {
		testEnv.DIVERSION_EMAIL = 'divert@test.example';
		const { question } = await createQuestionAndUsers();
		const moderator = await createUser('Mo Moderator');

		await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'approved'
		});

		const mails = await getEnqueuedMails(question.id);
		const politicianMail = mails.find((mail) => mail.kind === 'question-notification');
		expect(politicianMail?.recipient).toBe(testEnv.DIVERSION_EMAIL);
	});

	test('rejects a question without a reply token and mails only the asker', async () => {
		const { question, asker } = await createQuestionAndUsers();
		const moderator = await createUser('Mo Moderator');

		const result = await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'rejected'
		});

		expect(result).toMatchObject({ action: 'rejected' });
		const stored = await getQuestion(question.id);
		expect(stored.status).toBe('rejected');
		expect(stored.emailToken).toBeNull();

		const mails = await getEnqueuedMails(question.id);
		expect(mails).toHaveLength(1);
		expect(mails[0]).toMatchObject({ kind: 'moderation-notification', recipient: asker.email });
	});

	test('treats a second moderation of the same question as already handled', async () => {
		const { question } = await createQuestionAndUsers();
		const moderator = await createUser('Mo Moderator');

		const first = await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'approved'
		});
		const second = await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'rejected'
		});

		expect(first).toMatchObject({ action: 'approved' });
		expect(second).toEqual({ error: 'already-handled' });
		expect((await getQuestion(question.id)).status).toBe('approved');
		const auditRows = await db
			.select()
			.from(schema.moderationAction)
			.where(eq(schema.moderationAction.questionId, question.id));
		expect(auditRows).toHaveLength(1);
		expect(await getEnqueuedMails(question.id)).toHaveLength(2);
	});

	test('refuses to moderate an unverified question', async () => {
		const { question } = await createQuestionAndUsers({ verifiedAt: null });
		const moderator = await createUser('Mo Moderator');

		const result = await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'approved'
		});

		expect(result).toEqual({ error: 'not-verified' });
		expect((await getQuestion(question.id)).status).toBe('pending');
		expect(await getEnqueuedMails(question.id)).toHaveLength(0);
	});

	test('does not recreate the emailToken on an unsupported second approval', async () => {
		const { question } = await createQuestionAndUsers();
		const moderator = await createUser('Mo Moderator');

		await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'approved'
		});
		const emailToken = (await getQuestion(question.id)).emailToken;
		expect(emailToken).not.toBeNull();

		await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'approved'
		});
		expect((await getQuestion(question.id)).emailToken).toBe(emailToken);
	});

	test('updates the referenceDate', async () => {
		const start = new Date(new Date().getTime() - 20 * DAY_MS);
		const { question } = await createQuestionAndUsers({ referenceDate: start, createdAt: start });
		const moderator = await createUser('Mo Moderator');

		expect(timeDiff(question.referenceDate, start)).toBeLessThan(100);

		await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'approved',
			note: 'prima vraag'
		});

		const stored = await getQuestion(question.id);
		expect(timeDiff(stored.referenceDate, new Date())).toBeLessThan(100);
	});

	test('sends a mail to asker when proposing other politician', async () => {
		const { question, asker } = await createQuestionAndUsers();
		const moderator = await createUser('Mo Moderator');
		const { politician: otherPolitician, politicianUser } = (await createPolitician('Other Politician'));

		const result = await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'pending-wrong-politician',
			proposedPolitician: { ...otherPolitician, name: politicianUser.name }
		});

		expect(result).toMatchObject({ action: 'pending-wrong-politician' });

		const mails = await getEnqueuedMails(question.id);
		expect(mails).toHaveLength(1);
		const askerMail = mails.find((mail) => mail.kind === 'moderation-notification');
		expect(askerMail).toMatchObject({ recipient: asker.email });
		expect(askerMail?.body).toContain(`${testEnv.ORIGIN}/vragen/${question.slug}`);
		expect(askerMail?.body).toContain('Je vraag is gesteld aan een Kamerlid die geen woordvoerder is op het onderwerp van jouw vraag')
	});

	test('resets askerRemindedAt when proposing other politician', async () => {
		const overdueDate = new Date(new Date().getTime() - (SEND_ASKER_REMINDER_AFTER_DAYS + 10) * DAY_MS);
		const moderator = await createUser('Mo Moderator');
		const { question } = await createQuestionAndUsers(
			{
				status: 'pending-wrong-politician',
				createdAt: overdueDate,
				askerRemindedAt: overdueDate
			},
			false,
			moderator
		);
		expect(question.askerRemindedAt).not.toBeNull();
		let moderationAction = await getLastModerationActionForQuestion(question.id);
		expect(timeDiff(moderationAction.createdAt, overdueDate)).toBeLessThan(100);

		const result = await moderation.moderateQuestion({
			questionId: question.id,
			moderatorId: moderator.id,
			action: 'pending-wrong-politician'
		});

		expect(result).toMatchObject({ action: 'pending-wrong-politician' });
		const stored = await getQuestion(question.id);
		expect(stored.status).toBe('pending-wrong-politician');
		expect(stored.askerRemindedAt).toBeNull();
		moderationAction = await getLastModerationActionForQuestion(question.id);
		expect(timeDiff(moderationAction.createdAt, new Date())).toBeLessThan(100);
	});
});

describe('moderatedPoliticianChange', () => {
	test('updates the referenceDate', async () => {
		const start = new Date(new Date().getTime() - 20 * DAY_MS);
		const { question } = await createQuestionAndUsers({ referenceDate: start, createdAt: start, status: 'approved' });
		const moderator = await createUser('Mo Moderator');
		const selectedPolitician = (await createPolitician('Other Politician')).politician;

		expect(timeDiff(question.referenceDate, start)).toBeLessThan(100);

		await moderation.moderatedPoliticianChange({
			questionSlug: question.slug,
			selectedPoliticianSlug: selectedPolitician.slug,
			moderatorId: moderator.id
		})

		const stored = await getQuestion(question.id);
		expect(timeDiff(stored.referenceDate, new Date())).toBeLessThan(100);
	});
});
