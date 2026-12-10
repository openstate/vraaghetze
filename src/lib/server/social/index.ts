import { and, eq, inArray, lt, lte, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { dev } from '$app/environment';
import { env } from '$env/dynamic/private';
import { db, schema, type Transaction } from '../db';
import type { SocialNetwork } from '../db/app.schema';

const MAX_ATTEMPTS = 8;
const CLAIM_BATCH_SIZE = 10; // how many social posts are attempted to post per batch

// The longest post each network accepts. Both count graphemes (what a reader sees as one
// character). Bluesky adds the link in the embed card which saves space. Mastodon adds
// the link in the text. Mastodon counts a link as 23 graphemes, but the link is counted in
// full here to stay on the safe side.
export const MAX_POST_GRAPHEMES: Record<SocialNetwork, number> = {
	bluesky: 300,
	mastodon: 500
};

export type AnsweredQuestionForSocial = {
	id: string;
	title: string;
	slug: string;
	politicianName: string;
	politicianFraction?: string | null;
};

export function configuredNetworks(): SocialNetwork[] {
	const networks: SocialNetwork[] = [];
	if (env.MASTODON_INSTANCE && env.MASTODON_ACCESS_TOKEN) networks.push('mastodon');
	if (env.BLUESKY_IDENTIFIER && env.BLUESKY_APP_PASSWORD) networks.push('bluesky');
	return networks;
}

const segmenter = new Intl.Segmenter('nl', { granularity: 'grapheme' });

export function graphemeLength(text: string) {
	return [...segmenter.segment(text)].length;
}

function truncateGraphemes(text: string, max: number) {
	const graphemes = [...segmenter.segment(text)].map((segment) => segment.segment);
	if (graphemes.length <= max) return text;
	return (
		graphemes
			.slice(0, Math.max(0, max - 1))
			.join('')
			.trimEnd() + '…'
	);
}

export function questionUrl(slug: string) {
	return `${env.ORIGIN}/vragen/${slug}`;
}

// The title is shortened when the whole post would not fit, the link never is. Only Mastodon
// gets the link in the text, because it builds its preview card from it; Bluesky gets the
// link as a card below the post instead.
export function composePost(
	question: AnsweredQuestionForSocial,
	network: SocialNetwork,
	url: string
) {
	const politician = question.politicianFraction
		? `${question.politicianName} (${question.politicianFraction})`
		: question.politicianName;
	const intro = `${politician} heeft een vraag beantwoord op VraagHetZe:`;
	const link = network === 'mastodon' ? `\n\n${url}` : '';
	const build = (title: string) => `${intro}\n\n“${title}”${link}`;

	const room = MAX_POST_GRAPHEMES[network] - graphemeLength(build(''));
	return build(truncateGraphemes(question.title.trim(), room));
}

// called in the transaction that approves the answer, so a post exists if and only if the
// approval is committed. The unique index on (answer, network) keeps it to one post each.
export async function enqueueSocialPosts(
	tx: Transaction,
	question: AnsweredQuestionForSocial,
	answerId: string
) {
	const networks = configuredNetworks();
	if (networks.length === 0) return [];

	const url = questionUrl(question.slug);

	const rows = networks.map((network) => ({
		id: crypto.randomUUID(),
		network,
		questionId: question.id,
		answerId,
		text: composePost(question, network, url),
		url,
		idempotencyKey: network === 'bluesky' ? createTid() : crypto.randomUUID()
	}));

	await tx.insert(schema.socialOutbox).values(rows).onConflictDoNothing();
	return rows.map((row) => row.id);
}

// exponential backoff in SQL using each post's attempt count, max 4 hours
const backoff = sql`now() + least(pow(2, ${schema.socialOutbox.attempts}) * interval '5 minutes', interval '4 hours')`;

type SocialPost = typeof schema.socialOutbox.$inferSelect;

// check which social posts need to be sent and try sending them
async function deliverBatch() {
	const { claimed, posts } = await db.transaction(async (tx) => {
		const candidates = await tx
			.select({ id: schema.socialOutbox.id })
			.from(schema.socialOutbox)
			.where(
				and(
					inArray(schema.socialOutbox.status, ['queued', 'sending']),
					lte(schema.socialOutbox.nextAttemptAt, new Date()),
					lt(schema.socialOutbox.attempts, MAX_ATTEMPTS)
				)
			)
			.limit(CLAIM_BATCH_SIZE)
			.for('update', { skipLocked: true });

		if (candidates.length === 0) return { claimed: 0, posts: [] };

		const posts = await tx
			.update(schema.socialOutbox)
			.set({
				status: 'sending',
				attempts: sql`${schema.socialOutbox.attempts} + 1`,
				nextAttemptAt: backoff
			})
			.where(
				inArray(
					schema.socialOutbox.id,
					candidates.map((row) => row.id)
				)
			)
			.returning();

		return { claimed: candidates.length, posts };
	});

	let sent = 0;

	for (const post of posts) {
		try {
			const remoteUrl = await publish(post);
			await db
				.update(schema.socialOutbox)
				.set({ status: 'sent', sentAt: new Date(), remoteUrl, lastError: null })
				.where(eq(schema.socialOutbox.id, post.id));
			sent += 1;
		} catch (cause) {
			const lastError = cause instanceof Error ? cause.message : String(cause);
			console.error(`Posting to ${post.network} failed:`, lastError);
			await db
				.update(schema.socialOutbox)
				.set(
					post.attempts >= MAX_ATTEMPTS
						? { status: 'failed', lastError }
						: { status: 'queued', lastError }
				)
				.where(eq(schema.socialOutbox.id, post.id));
		}
	}

	return { claimed, sent };
}

// cronjob runs this every 5 minutes
export async function deliverSocialOutbox() {
	let delivered = 0;
	let batch;
	do {
		batch = await deliverBatch();
		delivered += batch.sent;
	} while (batch.claimed === CLAIM_BATCH_SIZE);
	return delivered;
}

async function publish(post: SocialPost): Promise<string | null> {
	if (process.env.ENV == 'testing' || dev) {
		console.log(`Social post to ${post.network}:\n${post.text}`);
		return null;
	}

	switch (post.network) {
		case 'mastodon':
			return postToMastodon(post);
		case 'bluesky':
			return postToBluesky(post);
	}
}

// --- Mastodon ---

async function postToMastodon(post: SocialPost) {
	const instance = (env.MASTODON_INSTANCE ?? '').replace(/\/+$/, '');
	const response = await fetch(`${instance}/api/v1/statuses`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${env.MASTODON_ACCESS_TOKEN}`,
			'Content-Type': 'application/json',
			// Mastodon returns the earlier status instead of posting again for a repeated key
			'Idempotency-Key': post.idempotencyKey
		},
		body: JSON.stringify({
			status: post.text,
			visibility: env.MASTODON_VISIBILITY || 'public',
			language: 'nl'
		})
	});

	if (!response.ok) {
		throw new Error(`Mastodon ${response.status}: ${await response.text()}`);
	}

	const status = (await response.json()) as { url?: string | null; uri?: string };
	return status.url ?? status.uri ?? null;
}

// --- Bluesky ---

const blueskyService = () => (env.BLUESKY_SERVICE || 'https://bsky.social').replace(/\/+$/, '');

// Generic fetch function for Bluesky API (xrpc)
async function xrpc<T>(method: string, init: RequestInit & { accessJwt?: string }): Promise<T> {
	const { accessJwt, ...rest } = init;
	const response = await fetch(`${blueskyService()}/xrpc/${method}`, {
		...rest,
		headers: {
			'Content-Type': 'application/json',
			...(accessJwt ? { Authorization: `Bearer ${accessJwt}` } : {}),
			...rest.headers
		}
	});

	if (!response.ok) {
		throw new Error(`Bluesky ${method} ${response.status}: ${await response.text()}`);
	}

	return (await response.json()) as T;
}

async function postToBluesky(post: SocialPost) {
	const session = await xrpc<{ did: string; handle: string; accessJwt: string }>(
		'com.atproto.server.createSession',
		{
			method: 'POST',
			body: JSON.stringify({
				identifier: env.BLUESKY_IDENTIFIER,
				password: env.BLUESKY_APP_PASSWORD
			})
		}
	);

	const postUrl = `https://bsky.app/profile/${session.handle}/post/${post.idempotencyKey}`;

	// a previous attempt may have created the post before failing to record that, so look
	// for the record under its fixed key first
	if (post.attempts > 1 && (await blueskyRecordExists(session, post.idempotencyKey))) {
		return postUrl;
	}

	const card = await loadLinkCard(post, session.accessJwt);
	const record = buildBlueskyRecord(post.text, post.url, new Date(), card);

	await xrpc('com.atproto.repo.createRecord', {
		method: 'POST',
		accessJwt: session.accessJwt,
		body: JSON.stringify({
			repo: session.did,
			collection: 'app.bsky.feed.post',
			rkey: post.idempotencyKey,
			record
		})
	});

	return postUrl;
}

async function blueskyRecordExists(session: { did: string; accessJwt: string }, rkey: string) {
	const params = new URLSearchParams({
		repo: session.did,
		collection: 'app.bsky.feed.post',
		rkey
	});
	const response = await fetch(`${blueskyService()}/xrpc/com.atproto.repo.getRecord?${params}`, {
		headers: { Authorization: `Bearer ${session.accessJwt}` }
	});
	return response.ok;
}

// the link card below the post: the question as title, the start of the answer as
// description and the politician's photo as thumbnail
const CARD_DESCRIPTION_GRAPHEMES = 300;

export type LinkCard = {
	title: string;
	description: string;
	thumb?: unknown;
};

export function cardDescription(answerBody: string) {
	return truncateGraphemes(answerBody.replace(/\s+/g, ' ').trim(), CARD_DESCRIPTION_GRAPHEMES);
}

async function loadLinkCard(post: SocialPost, accessJwt: string): Promise<LinkCard> {
	const [row] = await db
		.select({
			title: schema.question.title,
			body: schema.answer.body,
			image: schema.user.image
		})
		.from(schema.answer)
		.innerJoin(schema.question, eq(schema.answer.questionId, schema.question.id))
		.leftJoin(schema.user, eq(schema.question.assigneeId, schema.user.id))
		.where(eq(schema.answer.id, post.answerId))
		.limit(1);

	if (!row) return { title: 'VraagHetZe', description: '' };

	const card: LinkCard = { title: row.title, description: cardDescription(row.body) };

	// a missing or broken photo should not stop the post
	try {
		const thumb = row.image ? await uploadPhoto(row.image, accessJwt) : null;
		if (thumb) card.thumb = thumb;
	} catch (cause) {
		console.error('Uploading the politician photo to Bluesky failed:', cause);
	}

	return card;
}

// Bluesky shows a link card's image at about 1.91:1 and fills that frame, which crops a
// square photo and blows it up. The photo is therefore cropped to a circle and placed at its
// own size on a canvas of that shape, with a thin white ring around it.
export const CARD_IMAGE_WIDTH = 1000;
export const CARD_IMAGE_HEIGHT = 524;
export const CARD_BACKGROUND = '#3d1535';
const RING_WIDTH = 6;

export async function cardImage(photo: Buffer) {
	// a square photo at its own size, as large as fits inside the ring
	const maxSide = CARD_IMAGE_HEIGHT - 2 * RING_WIDTH;
	const square = await sharp(photo)
		.resize(maxSide, maxSide, { fit: 'cover', position: 'top', withoutEnlargement: true })
		.flatten({ background: '#ffffff' })
		.toBuffer({ resolveWithObject: true });

	const side = Math.min(square.info.width, square.info.height);
	const circleSvg = (diameter: number) =>
		Buffer.from(
			`<svg xmlns="http://www.w3.org/2000/svg" width="${diameter}" height="${diameter}">` +
				`<circle cx="${diameter / 2}" cy="${diameter / 2}" r="${diameter / 2}" fill="#ffffff"/></svg>`
		);

	// keep only the circle inside the photo: its corners become transparent
	const cropped = await sharp(square.data)
		.resize(side, side, { fit: 'cover', position: 'top' })
		.ensureAlpha()
		.composite([{ input: circleSvg(side), blend: 'dest-in' }])
		.png()
		.toBuffer();

	return sharp({
		create: {
			width: CARD_IMAGE_WIDTH,
			height: CARD_IMAGE_HEIGHT,
			channels: 3,
			background: CARD_BACKGROUND
		}
	})
		.composite([
			{ input: circleSvg(side + 2 * RING_WIDTH), gravity: 'center' },
			{ input: cropped, gravity: 'center' }
		])
		.jpeg({ quality: 90 })
		.toBuffer();
}

// photos are stored as a data URL (webp, 256x256); Bluesky gets a JPEG blob
async function uploadPhoto(dataUrl: string, accessJwt: string) {
	const match = /^data:[^;]+;base64,(.+)$/s.exec(dataUrl);
	if (!match) return null;

	const jpeg = await cardImage(Buffer.from(match[1], 'base64'));

	const { blob } = await xrpc<{ blob: unknown }>('com.atproto.repo.uploadBlob', {
		method: 'POST',
		accessJwt,
		headers: { 'Content-Type': 'image/jpeg' },
		body: new Uint8Array(jpeg)
	});
	return blob;
}

// Bluesky does not detect links in the text by itself: it needs a facet with the link's
// UTF-8 byte range. The external embed shows a link card below the post.
export function buildBlueskyRecord(text: string, url: string, createdAt: Date, card: LinkCard) {
	const encoder = new TextEncoder();
	const charIndex = text.lastIndexOf(url);
	const facets =
		charIndex === -1
			? []
			: (() => {
					const byteStart = encoder.encode(text.slice(0, charIndex)).length;
					const byteEnd = byteStart + encoder.encode(url).length;
					return [
						{
							index: { byteStart, byteEnd },
							features: [{ $type: 'app.bsky.richtext.facet#link', uri: url }]
						}
					];
				})();

	return {
		$type: 'app.bsky.feed.post',
		text,
		facets,
		langs: ['nl'],
		embed: {
			$type: 'app.bsky.embed.external',
			external: {
				uri: url,
				title: card.title,
				description: card.description,
				...(card.thumb ? { thumb: card.thumb } : {})
			}
		},
		createdAt: createdAt.toISOString()
	};
}
// a record key in the TID format Bluesky uses for posts: 53 bits of microseconds since
// the epoch and 10 bits of clock id, written in sortable base32
const TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';

export function createTid(now = Date.now()) {
	const micros = BigInt(now) * 1000n + BigInt(Math.floor(Math.random() * 1000));
	const clockId = BigInt(Math.floor(Math.random() * 1024));
	let value = (micros << 10n) | clockId;

	let tid = '';
	for (let i = 0; i < 13; i++) {
		tid = TID_ALPHABET[Number(value & 31n)] + tid;
		value >>= 5n;
	}
	return tid;
}
