import { eq } from 'drizzle-orm';
import { convert } from 'html-to-text';
import { env } from '$env/dynamic/private';
import { schema, type Transaction } from '$lib/server/db';
import { enqueueMail, sendMail } from './outbox';
import MagicLinkConfirm from './templates/magic-link-confirm.svelte';
import MagicLinkFollow from './templates/magic-link-follow.svelte';
import MagicLinkLogin from './templates/magic-link-login.svelte';
import MagicLinkCode from './templates/magic-link-code.svelte';
import QuestionConfirmation from './templates/question-confirmation.svelte';
import QuestionPolitician from './templates/question-politician.svelte';
import QuestionReminderPolitician from './templates/question-reminder-politician.svelte';
import QuestionReminderAsker from './templates/question-reminder-asker.svelte';
import QuestionApproved from './templates/question-approved.svelte';
import QuestionRejected from './templates/question-rejected.svelte';
import QuestionProposedPolitician from './templates/question-proposed-politician.svelte';
import QuestionAnswered from './templates/question-answered.svelte';
import QuestionUpdated from './templates/question-updated.svelte';
import QuestionAnsweredFollowers from './templates/question-answered-followers.svelte';
import { render } from 'svelte/server';
import { rejectionReasonTexts } from '$lib/moderation';
import { MAGIC_LINK_EXPIRY_DAYS } from '../auth';
import { getBasicUserInfoById } from '../auth';
import type { PoliticianType } from '../politicians';
import type { ListQuestionType } from '../moderation';
import { getQuestion } from '../questions';
import { formatDate } from '$lib/date-time';
import { countForQuestion } from '../follows';
import { REMOVE_QUESTION_AFTER_WEEKS } from '$lib/general';

// pre-launch safety: when DIVERSION_EMAIL is set, all politician-facing mail goes to
// that address and replies from it are accepted as if from the assigned politician
export const resolveMailAddress = (address: string) => env.DIVERSION_EMAIL || address;

const stripComments = (body: string) => {
	return body.replace(/<!--[^-]*-->/g, '');
};

// the sign-in link is worded after the flow it was requested from
const magicLinkCopy = {
	confirm: (url: string) => ({
		subject: 'Bevestig je vraag op VraagHetZe',
		body: stripComments(
			render(MagicLinkConfirm, { props: { url: url, valid: MAGIC_LINK_EXPIRY_DAYS } }).body
		)
	}),
	follow: (url: string) => ({
		subject: 'Volg een vraag op VraagHetZe',
		body: stripComments(render(MagicLinkFollow, { props: { url: url } }).body)
	}),
	login: (url: string) => ({
		subject: 'Je inloglink voor VraagHetZe',
		body: stripComments(render(MagicLinkLogin, { props: { url: url } }).body)
	}),
	sendCode: (code: string) => ({
		subject: 'Je inlogcode voor VraagHetZe',
		body: stripComments(render(MagicLinkCode, { props: { code: code } }).body)
	})
};

export type MagicLinkPurpose = keyof typeof magicLinkCopy;

type MagicLink = {
	recipient: string;
	urlOrToken: string;
	purpose: MagicLinkPurpose;
	expiresAt: Date;
};

export function sendMagicLinkMail({ recipient, urlOrToken, purpose, expiresAt }: MagicLink) {
	const { subject, body } = magicLinkCopy[purpose](urlOrToken);

	return sendMail({ kind: 'magic-link', recipient, subject, body, expiresAt });
}

export const replyToForToken = (emailToken: string) => {
	return `antwoord+${emailToken}@${env.EMAIL_DOMAIN}`;
};

type VerifiedQuestion = {
	id: string;
	title: string;
	slug: string;
	userId: string;
	assigneeId: string;
};

// sends a receipt to the asker as soon as the question is theirs for certain and before a
// moderator has looked at it
export async function sendConfirmationMail(question: VerifiedQuestion) {
	const asker = await getBasicUserInfoById(question.userId);

	const politician = await getBasicUserInfoById(question.assigneeId);

	const result = render(QuestionConfirmation, {
		props: {
			askerName: asker.name,
			politicianName: politician.name,
			questionTitle: question.title,
			questionUrl: `${env.ORIGIN}/vragen/${question.slug}`,
			moderationUrl: `${env.ORIGIN}/moderatie`
		}
	});

	const text = convert(result.body);

	return sendMail({
		kind: 'question-confirmation',
		questionId: question.id,
		recipient: asker.email,
		subject: 'We hebben je vraag op VraagHetZe ontvangen',
		body: stripComments(text)
	});
}

type ModeratedQuestion = {
	id: string;
	title: string;
	body: string;
	slug: string;
	userId: string;
	assigneeId: string;
	emailToken: string | null;
};

// enqueues a notification to the politician and a confirmation to the asker
export async function enqueueApprovalMails(tx: Transaction, question: ModeratedQuestion) {
	const asker = await getBasicUserInfoById(question.userId, tx);

	const politician = await getBasicUserInfoById(question.assigneeId, tx);

	await enqueueQuestionNotificationMail(
		tx,
		question,
		asker.name,
		politician.name,
		politician.email
	);

	const result = render(QuestionApproved, {
		props: {
			askerName: asker.name,
			politicianName: politician.name,
			questionTitle: question.title,
			questionUrl: `${env.ORIGIN}/vragen/${question.slug}`
		}
	});

	const text = convert(result.body);

	await enqueueMail({
		kind: 'moderation-notification',
		questionId: question.id,
		recipient: asker.email,
		subject: 'Je vraag op VraagHetZe is goedgekeurd',
		body: stripComments(text),
		transaction: tx
	});
}

export async function enqueueQuestionNotificationMail(
	tx: Transaction,
	question: ModeratedQuestion,
	askerName: string,
	politicianName: string,
	politicianEmail: string
) {
	const result = render(QuestionPolitician, {
		props: {
			askerName: askerName,
			politicianName: politicianName,
			questionTitle: question.title,
			questionBody: question.body,
			questionUrl: `${env.ORIGIN}/vragen/${question.slug}`,
			replyTo: replyToForToken(question.emailToken!)
		}
	});

	const text = convert(result.body);

	await enqueueMail({
		kind: 'question-notification',
		questionId: question.id,
		recipient: resolveMailAddress(politicianEmail),
		replyTo: replyToForToken(question.emailToken!),
		subject: `Nieuwe vraag via VraagHetZe van ${askerName}`,
		body: stripComments(text),
		transaction: tx
	});
}

// enqueues a rejection notice to the asker, no mail to the politician
export async function enqueueRejectionMail(
	tx: Transaction,
	question: ModeratedQuestion,
	rejectionReason: string
) {
	const asker = await getBasicUserInfoById(question.userId, tx);

	const politician = await getBasicUserInfoById(question.assigneeId, tx);

	const result = render(QuestionRejected, {
		props: {
			askerName: asker.name,
			politicianName: politician.name,
			questionTitle: question.title,
			questionBody: question.body,
			moderationUrl: `${env.ORIGIN}/moderatie`,
			rejectionReasons: rejectionReasonTexts(rejectionReason)
		}
	});

	const text = convert(result.body);

	return enqueueMail({
		kind: 'moderation-notification',
		questionId: question.id,
		recipient: asker.email,
		subject: 'Je vraag op VraagHetZe is niet goedgekeurd',
		body: stripComments(text),
		transaction: tx
	});
}

type AnsweredQuestion = {
	id: string;
	title: string;
	slug: string;
	askerName: string;
	askerEmail: string;
	politicianName: string;
};

// enqueues a notification to the asker that their question received a public answer
export function enqueueAnswerMail(tx: Transaction, question: AnsweredQuestion) {
	const result = render(QuestionAnswered, {
		props: {
			askerName: question.askerName,
			politicianName: question.politicianName,
			questionTitle: question.title,
			questionUrl: `${env.ORIGIN}/vragen/${question.slug}`
		}
	});

	const text = convert(result.body);

	return enqueueMail({
		kind: 'answer-notification',
		questionId: question.id,
		recipient: question.askerEmail,
		subject: 'Je vraag op VraagHetZe is beantwoord',
		body: stripComments(text),
		transaction: tx
	});
}

// enqueues the same notification to everyone following the question
export async function enqueueFollowerMails(tx: Transaction, question: AnsweredQuestion) {
	const followers = await tx
		.select({ name: schema.user.name, email: schema.user.email })
		.from(schema.questionFollow)
		.innerJoin(schema.user, eq(schema.questionFollow.userId, schema.user.id))
		.where(eq(schema.questionFollow.questionId, question.id));

	for (const follower of followers) {
		const result = render(QuestionAnsweredFollowers, {
			props: {
				followerName: follower.name,
				politicianName: question.politicianName,
				questionTitle: question.title,
				questionUrl: `${env.ORIGIN}/vragen/${question.slug}`
			}
		});

		const text = convert(result.body);
	
		await enqueueMail({
			kind: 'follow-notification',
			questionId: question.id,
			recipient: follower.email,
			subject: 'Een vraag die je volgt is beantwoord',
			body: stripComments(text),
			transaction: tx
		});
	}
}

// enqueues a notification to the asker that their question received a non-final answer
export function enqueueUpdateAskerMail(tx: Transaction, question: AnsweredQuestion) {
	const result = render(QuestionUpdated, {
		props: {
			askerName: question.askerName,
			politicianName: question.politicianName,
			questionTitle: question.title,
			questionUrl: `${env.ORIGIN}/vragen/${question.slug}`
		}
	});

	return enqueueMail({
		kind: 'answer-notification',
		questionId: question.id,
		recipient: question.askerEmail,
		subject: 'Je vraag op VraagHetZe heeft een update',
		body: stripComments(result.body),
		transaction: tx
	});
}

async function getVarsForProposal(
	tx: Transaction,
	question: Pick<
		typeof schema.question.$inferInsert,
		'id' | 'userId' | 'assigneeId' | 'slug' | 'title'
	>
) {
	const asker = await getBasicUserInfoById(question.userId, tx);

	const politician = await getBasicUserInfoById(question.assigneeId, tx);

	const approvalUrl = new URL(`/vragen/${question.slug}`, env.ORIGIN);
	approvalUrl.searchParams.set('doel', 'kamerlid_wijzigen');

	return { asker, politician, approvalUrl };
}

// enqueues a proposed politician to the asker, no mail to the politician
export async function enqueueProposedPoliticianMail(
	tx: Transaction,
	question: Pick<
		typeof schema.question.$inferInsert,
		'id' | 'userId' | 'assigneeId' | 'slug' | 'title'
	>,
	proposedPolitician: Pick<PoliticianType, 'name'>
) {
	const { asker, politician, approvalUrl } = await getVarsForProposal(tx, question);

	const result = render(QuestionProposedPolitician, {
		props: {
			askerName: asker.name,
			politicianName: politician.name,
			proposedPoliticianName: proposedPolitician.name,
			questionTitle: question.title,
			approvalUrl: approvalUrl.toString(),
			supportEmail: env.EMAIL_INBOX
		}
	});

	return enqueueMail({
		kind: 'moderation-notification',
		questionId: question.id,
		recipient: asker.email,
		subject: 'Voorgestelde wijziging Kamerlid voor jouw vraag',
		body: stripComments(result.body),
		transaction: tx
	});
}

// enqueues a reminder to the politician
export async function enqueuePoliticianReminderMail(tx: Transaction, question: ListQuestionType) {
	const fullQuestion = await getQuestion(question.id); // emailToken and assigneeId not in question
	const politician = await getBasicUserInfoById(fullQuestion.assigneeId, tx);
	if (fullQuestion.remindedAt) return;
	const { followers } = await countForQuestion(question.id, null);

	const result = render(QuestionReminderPolitician, {
		props: {
			askerName: question.authorName,
			politicianName: question.politicianName,
			questionTitle: fullQuestion.title,
			questionBody: fullQuestion.body,
			questionUrl: `${env.ORIGIN}/vragen/${fullQuestion.slug}`,
			questionDate: formatDate(fullQuestion.createdAt),
			replyTo: replyToForToken(fullQuestion.emailToken!),
			followers
		}
	});
	// The question-reminder-politician template contains conditionals which swallow whitespace when rendered as text template.
	// Therefore this template was converted to a HTML template and here converted to a text template which outputs
	// whitespace correctly. Use convert for other templates when required.
	const text = convert(result.body);

	return enqueueMail({
		kind: 'question-reminder',
		questionId: question.id,
		recipient: resolveMailAddress(politician.email),
		replyTo: replyToForToken(fullQuestion.emailToken!),
		subject: `Herinnering: de vraag van ${question.authorName} op VraagHetZe is nog onbeantwoord`,
		body: stripComments(text),
		transaction: tx
	});
}

// enqueues a reminder to the asker
export async function enqueueAskerReminderMail(
	tx: Transaction,
	question: Pick<
		typeof schema.question.$inferInsert,
		'id' | 'userId' | 'assigneeId' | 'slug' | 'title'
	>,
	proposedPolitician: Pick<PoliticianType, 'name'>
) {
	const { asker, politician, approvalUrl } = await getVarsForProposal(tx, question);

	const result = render(QuestionReminderAsker, {
		props: {
			askerName: asker.name,
			politicianName: politician.name,
			proposedPoliticianName: proposedPolitician.name,
			questionTitle: question.title,
			approvalUrl: approvalUrl.toString(),
			supportEmail: env.EMAIL_INBOX,
			weeksUntilRemoval: REMOVE_QUESTION_AFTER_WEEKS
		}
	});

	// Convert HTML to plain text
	const text = convert(result.body);

	return enqueueMail({
		kind: 'question-reminder-asker',
		questionId: question.id,
		recipient: asker.email,
		subject: `Herinnering: voorgestelde wijziging Kamerlid voor jouw vraag`,
		body: stripComments(text),
		transaction: tx
	});
}