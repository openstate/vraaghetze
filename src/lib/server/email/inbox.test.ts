import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '$lib/server/db';
import { receiveInboundEmail } from './inbox';
import { makeEmail } from '$e2e/test-utils';
import { createQuestionAndUsers, createUser } from '$lib/test-utils';

const testEnv = vi.hoisted(() => ({
	DIVERSION_EMAIL: '',
	EMAIL_DOMAIN: 'test.example',
	EMAIL_INBOX: 'inbox@test.example',
	ORIGIN: 'https://test.example'
}));

vi.mock('$env/dynamic/private', () => ({ env: testEnv }));

async function myCreateQuestionAndUsers(
	overrides: Partial<typeof schema.question.$inferInsert> = {}
) {
	return createQuestionAndUsers(
		{
			verifiedAt: null,
			status: 'approved',
			emailToken: crypto.randomUUID(),
			...overrides
		},
		false
	);
}

async function getInboxRow(sender: string) {
	const [row] = await db.select().from(schema.inbox).where(eq(schema.inbox.fromAddress, sender));
	return row;
}

beforeEach(async () => {
	await db.transaction(async (tx) => {
		await tx.delete(schema.inbox);
		await tx.delete(schema.moderationAction);
		await tx.delete(schema.question);
		await tx.delete(schema.user);
	});
});

afterEach(() => {
	testEnv.DIVERSION_EMAIL = '';
});

describe('receiveInboundEmail', () => {
	test('stores the answer for moderation without notifying anyone', async () => {
		const { question, politicianUser } = await myCreateQuestionAndUsers();

		await receiveInboundEmail(makeEmail(politicianUser.email, question.emailToken), new Uint8Array());

		const stored = await getInboxRow(politicianUser.email);
		expect(stored.status).toBe('processed');
		expect(stored.reason).toBeNull();
		expect(stored.processedAt).not.toBeNull();
		expect(stored.token).toBe(question.emailToken);

		const [answer] = await db
			.select()
			.from(schema.answer)
			.where(eq(schema.answer.questionId, question.id));

		expect(answer).toMatchObject({
			userId: politicianUser.id,
			body: 'Mijn antwoord op uw vraag.',
			status: 'pending'
		});
		expect(stored.answerId).toBe(answer.id);

		const mails = await db
			.select()
			.from(schema.outbox)
			.where(eq(schema.outbox.questionId, question.id));

		expect(mails).toHaveLength(0);
	});

	test('stores a second reply as long as nothing has been published', async () => {
		const { question, politicianUser } = await myCreateQuestionAndUsers();

		await receiveInboundEmail(makeEmail(politicianUser.email, question.emailToken), new Uint8Array());
		await receiveInboundEmail(
			makeEmail(politicianUser.email, question.emailToken, { text: 'Nu mijn echte antwoord.' }),
			new Uint8Array()
		);

		const answers = await db
			.select()
			.from(schema.answer)
			.where(eq(schema.answer.questionId, question.id));

		expect(answers).toHaveLength(2);
		expect(answers.map((answer) => answer.status)).toEqual(['pending', 'pending']);
	});

	test('ignores a duplicate delivery of the same mail', async () => {
		const { question, politicianUser } = await myCreateQuestionAndUsers();
		const email = makeEmail(politicianUser.email, question.emailToken);

		await receiveInboundEmail(email, new Uint8Array());
		await receiveInboundEmail(email, new Uint8Array());

		const inboxRows = await db
			.select()
			.from(schema.inbox)
			.where(eq(schema.inbox.fromAddress, politicianUser.email));

		expect(inboxRows).toHaveLength(1);
		expect(inboxRows[0].token).toBe(question.emailToken);

		const answers = await db
			.select()
			.from(schema.answer)
			.where(eq(schema.answer.questionId, question.id));

		expect(answers).toHaveLength(1);
	});

	test('ignores mail without an answer token', async () => {
		const { politicianUser } = await myCreateQuestionAndUsers();

		await receiveInboundEmail(makeEmail(politicianUser.email, null), new Uint8Array());

		const stored = await getInboxRow(politicianUser.email);
		expect(stored.status).toBe('ignored');
		expect(stored.answerId).toBeNull();
		expect(stored.token).toBeNull();
	});

	test('ignores auto-replies', async () => {
		const { question, politicianUser } = await myCreateQuestionAndUsers();
		const email = makeEmail(politicianUser.email, question.emailToken, {
			headers: 'Precedence: bulk'
		});

		await receiveInboundEmail(email, new Uint8Array());

		const stored = await getInboxRow(politicianUser.email);
		expect(stored.status).toBe('ignored');
		expect(stored.token).toBe(question.emailToken);
		expect(stored.answerId).toBeNull();
	});

	test('ignores bounces with an empty envelope sender', async () => {
		const { question, politicianUser } = await myCreateQuestionAndUsers();
		const email = makeEmail(politicianUser.email, question.emailToken);
		email.envelope = { ...email.envelope, from: '' };

		await receiveInboundEmail(email, new Uint8Array());

		const stored = await getInboxRow(politicianUser.email);
		expect(stored.status).toBe('ignored');
		expect(stored.token).toBe(question.emailToken);
		expect(stored.answerId).toBeNull();
	});

	test('ignores mail from an unverified sender', async () => {
		const { question, politicianUser } = await myCreateQuestionAndUsers();
		const email = makeEmail(politicianUser.email, question.emailToken, {
			dkim: '{@test.example : fail}'
		});

		await receiveInboundEmail(email, new Uint8Array());

		const stored = await getInboxRow(politicianUser.email);
		expect(stored.status).toBe('ignored_dkim_failure');
		expect(stored.token).toBe(question.emailToken);
		expect(stored.answerId).toBeNull();
	});

	test('ignores mail with an unknown token', async () => {
		const unknownToken = crypto.randomUUID();
		const sender = `${crypto.randomUUID()}@test.example`;

		await receiveInboundEmail(makeEmail(sender, unknownToken), new Uint8Array());

		const stored = await getInboxRow(sender);
		expect(stored.status).toBe('ignored');
		expect(stored.token).toBe(unknownToken);
		expect(stored.answerId).toBeNull();
	});

	test('ignores replies to a question that is not approved', async () => {
		const { question, politicianUser } = await myCreateQuestionAndUsers({
			status: 'pending'
		});

		await receiveInboundEmail(makeEmail(politicianUser.email, question.emailToken), new Uint8Array());

		const stored = await getInboxRow(politicianUser.email);
		expect(stored.status).toBe('ignored_question_not_approved');
		expect(stored.token).toBe(question.emailToken);
		expect(stored.answerId).toBeNull();
	});

	test('ignores replies to an already answered question', async () => {
		const { question, politicianUser } = await myCreateQuestionAndUsers();
		await db.insert(schema.answer).values({
			id: crypto.randomUUID(),
			questionId: question.id,
			userId: politicianUser.id,
			body: 'Eerder antwoord.',
			status: 'approved'
		});

		await receiveInboundEmail(makeEmail(politicianUser.email, question.emailToken), new Uint8Array());

		const stored = await getInboxRow(politicianUser.email);
		expect(stored.status).toBe('ignored_question_already_answered');
		expect(stored.token).toBe(question.emailToken);
		expect(stored.answerId).toBeNull();
	});

	test('processes mail from someone other than the assigned politician', async () => {
		const { question } = await myCreateQuestionAndUsers();
		const stranger = await createUser('Sjaak Stranger');

		await receiveInboundEmail(makeEmail(stranger.email, question.emailToken), new Uint8Array());

		const stored = await getInboxRow(stranger.email);
		expect(stored.status).toBe('processed');
		expect(stored.reason).toBeNull();
		expect(stored.processedAt).not.toBeNull();
		expect(stored.token).toBe(question.emailToken);
		expect(stored.answerId).not.toBeNull();
	});

	test('ignores mail with an empty reply text', async () => {
		const { question, politicianUser } = await myCreateQuestionAndUsers();
		const email = makeEmail(politicianUser.email, question.emailToken, { text: '' });

		await receiveInboundEmail(email, new Uint8Array());

		const stored = await getInboxRow(politicianUser.email);
		expect(stored.status).toBe('ignored');
		expect(stored.token).toBe(question.emailToken);
		expect(stored.answerId).toBeNull();
	});

	test('accepts replies from the diversion address when DIVERSION_EMAIL is set', async () => {
		testEnv.DIVERSION_EMAIL = 'divert@test.example';
		const { question } = await myCreateQuestionAndUsers();

		await receiveInboundEmail(
			makeEmail(testEnv.DIVERSION_EMAIL, question.emailToken),
			new Uint8Array()
		);

		const stored = await getInboxRow(testEnv.DIVERSION_EMAIL);
		expect(stored.status).toBe('processed');
		expect(stored.token).toBe(question.emailToken);
		expect(stored.answerId).not.toBeNull();
	});
});
