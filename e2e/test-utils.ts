import { db, schema } from '$lib/server/db';
import { readFileSync, writeFileSync } from 'fs';
import { and, desc, eq } from 'drizzle-orm';
import type { Page } from '@playwright/test';
import {
	dedupKey,
	extractAddress,
	extractToken,
	isSenderVerified,
	type InboundEmail
} from '$lib/server/email/parse-inbound';
import type { InboxStatus } from '$lib/moderation';
import { randomUUID } from 'crypto';
import { DAY_MS, SEND_ASKER_REMINDER_AFTER_DAYS } from '$lib/general';
import type { PoliticianType } from '$lib/server/politicians';

export const unitTestBeforeEach = async () => {
	await db.delete(schema.moderationAction);
	await db.delete(schema.inbox);
	await db.delete(schema.answer);
	await db.delete(schema.question);
	await db.delete(schema.session);
};

export const e2eTestBeforeEach = async (page: Page) => {
	await unitTestBeforeEach();
	await page.setViewportSize({ width: 1280, height: 1200 });
};

export async function createQuestion(
	asker: typeof schema.user.$inferInsert,
	politicianUser: typeof schema.user.$inferInsert,
	overrides: Partial<typeof schema.question.$inferInsert> = {},
	moderator?: typeof schema.user.$inferInsert
) {
	const id = crypto.randomUUID();
	const emailToken = overrides.status === 'approved' ? randomUUID() : null;
	const fractionId = await getAssigneeFractionIdForPoliticianUser(politicianUser.id);

	const [question] = await db
		.insert(schema.question)
		.values({
			id,
			userId: asker.id,
			assigneeId: politicianUser.id,
			assigneeFractionId: fractionId,
			title: 'Wat vindt u van de toeslagen?',
			body: 'Graag een toelichting.',
			slug: `testvraag-${id}`,
			verifiedAt: new Date(),
			emailToken: emailToken,
			...overrides
		})
		.returning();

	if (question.status !== 'pending' && question.status !== 'answered' && moderator) {
		await db
			.insert(schema.moderationAction)
			.values({
				id: crypto.randomUUID(),
				questionId: question.id,
				moderatorId: moderator.id,
				action: question.status,
				createdAt: question.createdAt
		});
	}

	return question;
}

export async function createAnswer(
	question: { id: string; assigneeId: string; emailToken: string | null },
	sendingTo: string,
	overrides: Partial<typeof schema.answer.$inferInsert> = {}
) {
	const [answer] = await db
		.insert(schema.answer)
		.values({
			id: crypto.randomUUID(),
			questionId: question.id,
			userId: question.assigneeId,
			body: 'Mijn antwoord op uw vraag.',
			...overrides
		})
		.returning();

	if (answer.status === 'approved') {
		await db
			.update(schema.question)
			.set({ status: 'answered' })
			.where(eq(schema.question.id, question.id));
	}

	const mail = makeEmail(sendingTo, question.emailToken, {
		subject: `Re: Uw vraag ${crypto.randomUUID()}`
	});
	await createInboxRow(mail, 'processed', answer.id);

	return answer;
}

export async function proposeOtherPolitician(
	questionId: string,
	moderatorId: string,
	proposedPolitician: Pick<PoliticianType, 'name' | 'slug'>
) {
	await db
		.update(schema.question)
		.set({
			status: 'pending-wrong-politician',
			askerRemindedAt: null
		})
		.where(
			and(
				eq(schema.question.id, questionId)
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

	const meta = { proposedPoliticianSlug: proposedPolitician.slug };

	await db.insert(schema.moderationAction).values({
		id: crypto.randomUUID(),
		moderatorId,
		questionId,
		action: 'pending-wrong-politician',
		meta,
		createdAt: new Date()
	}).returning();
}

export async function follow(questionId: string, userId: string) {
	await db
		.insert(schema.questionFollow)
		.values({ id: crypto.randomUUID(), questionId: questionId, userId })
		.onConflictDoNothing();

	return { followed: true as const };
}

export const timeDiff = (date1: Date, date2: Date) => {
	return Math.abs(date1.valueOf() - date2.valueOf());
};

export function makeEmail(
	sender: string,
	token: string | null,
	overrides: Partial<InboundEmail> = {}
): InboundEmail {
	const to = token ? `antwoord+${token}@test.example` : 'info@test.example';

	return {
		headers: `From: Jan Jansen <${sender}>`,
		dkim: `{@${sender.split('@')[1]} : pass}`,
		SPF: 'pass',
		to,
		from: `Jan Jansen <${sender}>`,
		subject: 'Re: Uw vraag',
		text: 'Mijn antwoord op uw vraag.',
		sender_ip: '127.0.0.1',
		envelope: { from: sender, to: [to] },
		charsets: {},
		...overrides
	};
}

export async function createInboxRow(
	email: InboundEmail,
	status?: InboxStatus,
	answerId?: string,
	bodyBytes?: Uint8Array
) {
	const [row] = await db
		.insert(schema.inbox)
		.values({
			id: crypto.randomUUID(),
			dedupKey: dedupKey(email),
			fromAddress: extractAddress(email.from),
			token: extractToken(email.envelope.to, email.to),
			subject: email.subject,
			dkimVerified: isSenderVerified(email),
			status: status ?? 'received',
			payload: email,
			answerId: answerId ?? null,
			bodyBytes: bodyBytes ?? new Uint8Array()
		})
		.onConflictDoNothing({ target: schema.inbox.dedupKey })
		.returning();

	return row;
}

export async function getLastModerationActionForQuestion(questionId: string) {
	const [moderationAction] = await db
		.select()
		.from(schema.moderationAction)
		.where(eq(schema.moderationAction.questionId, questionId))
		.orderBy(desc(schema.moderationAction.createdAt))
		.limit(1);

	return moderationAction;
}

export async function getLastModerationActionForAnswer(answerId: string) {
	const [moderationAction] = await db
		.select()
		.from(schema.moderationAction)
		.where(eq(schema.moderationAction.answerId, answerId))
		.orderBy(desc(schema.moderationAction.createdAt))
		.limit(1);

	return moderationAction;
}

export async function getAssigneeFractionIdForPoliticianUser(userId: string) {
	const [fraction] = await db
		.select({ id: schema.fraction.id })
		.from(schema.fraction)
		.innerJoin(schema.politician, eq(schema.politician.fractionId, schema.fraction.id))
		.where(eq(schema.politician.userId, userId))
		.limit(1);

		return fraction.id;
}

export async function getInboxEmail(sender: string) {
	const [row] = await db.select().from(schema.inbox).where(eq(schema.inbox.fromAddress, sender));

	return row;
}

export async function getInboxEmailById(id: string) {
	const [row] = await db.select().from(schema.inbox).where(eq(schema.inbox.id, id));

	return row;
}

async function getMagicLinkIdentifier(email: string) {
	const [row] = await db
		.select({ id: schema.verification.identifier })
		.from(schema.verification)
		.where(eq(schema.verification.value, `{"email":"${email}"}`))
		.limit(1);

	return row.id;
}

export async function getMagicLinkMail(email: string) {
	const magicLinkIdentifier = await getMagicLinkIdentifier(email);
	let contents = JSON.parse(
		readFileSync(`./test-results/mails/${magicLinkIdentifier}.json`).toString()
	);

	let match = /\s(http:\/\/127.0.0.1:4173\/api\/auth\/magic-link[^\s]+)\s/.exec(contents.body);
	if (match) {
		contents = { ...contents, magicLinkUrl: match[1] };
	}

	match = /\sHierbij de code om in te loggen:\s+([^\s]+)\s/.exec(contents.body);
	if (match) {
		contents = { ...contents, code: match[1] };
	}

	return contents;
}

export async function getEnqueuedMail(email: string) {
	const contents = JSON.parse(readFileSync(`./test-results/mails/${email}.json`).toString());

	return contents;
}

type CreateSendgridCurlScriptType = {
	filename: string;
	fromEmail: string;
	emailToken: string;
	subject?: string; // Specify either subject or subjectFilename
	subjectFilename?: string;
	text?: string; // specify either text or textFilename
	textFilename?: string;
	charsets?: { text?: string; subject?: string };
};

export const createSendgridCurlScript = (options: CreateSendgridCurlScriptType) => {
	const script =
		`#!/bin/bash
FROM_NAME="Jan Jansen"
FROM_DOMAIN=${options.fromEmail.split('@')[1]}
FROM_EMAIL="${options.fromEmail}"
EMAIL_TOKEN="${options.emailToken}"
SUBJECT=` +
		(options.subject ? `"${options.subject}"` : `\`cat ${options.subjectFilename}\``) +
		`
TEXT=` +
		(options.text ? `"${options.text}"` : `\`cat ${options.textFilename}\``) +
		`

# Get environment variables
source "${process.cwd()}/.env"

PARAMS=(
  -H 'Content-type: multipart/form-data'
  -F headers="From: $FROM_NAME <$FROM_EMAIL>"
  -F dkim="{@$FROM_DOMAIN : pass}"
  -F SPF=pass
  -F to="antwoord+$EMAIL_TOKEN@vraaghetze.nu"
  -F from="$FROM_NAME <$FROM_EMAIL>"
  -F subject="$SUBJECT"
  -F text="$TEXT"
  -F sender_ip=127.0.0.1
  -F envelope="{ \\"from\\": \\"$FROM_EMAIL\\", \\"to\\": [\\"antwoord+$EMAIL_TOKEN@vraaghetze.nu\\"] }"
  -F charsets="{ \\"to\\": \\"UTF-8\\", \\"subject\\": \\"${options.charsets?.subject ?? 'UTF-8'}\\", \\"text\\": \\"${options.charsets?.text ?? 'UTF-8'}\\" }"
)
curl -X POST "http://127.0.0.1:4173/api/sendgrid/inbound?token=$INBOUND_MAIL_TOKEN" "$\{PARAMS[@]}"`;

	const scriptName = `${process.cwd()}/test-results/bash-scripts/${options.filename}`;
	writeFileSync(scriptName, script, { mode: '555' });

	return scriptName;
};

type CreateEncodedTextFileType = {
	text: string;
	encoding: string;
	filename: string;
};

export const createEncodedTextFile = (options: CreateEncodedTextFileType) => {
	const textFilename = `${process.cwd()}/test-results/bash-scripts/${options.filename}.txt`;
	writeFileSync(textFilename, options.text, { encoding: options.encoding as BufferEncoding });

	return textFilename;
};

export const between = (min: number, max: number) => min + Math.random() * (max - min);

export function overdueDateAsker() {
	const ms = between(
		(SEND_ASKER_REMINDER_AFTER_DAYS + 1) * DAY_MS,
		(SEND_ASKER_REMINDER_AFTER_DAYS + 10) * DAY_MS
	);
	return new Date(new Date().getTime() - ms);
}
