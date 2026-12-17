import sharp from 'sharp';
import { describe, expect, test, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: { ORIGIN: 'https://test.example' } }));

import {
	MAX_POST_GRAPHEMES,
	CARD_IMAGE_HEIGHT,
	CARD_IMAGE_WIDTH,
	buildBlueskyRecord,
	cardDescription,
	cardImage,
	composePost,
	createTid,
	graphemeLength
} from './index';

const url = 'https://test.example/vragen/waarom-is-de-trein-zo-duur';

describe('composePost', () => {
	const question = {
		id: '1',
		slug: 'x',
		title: 'Waarom is de trein zo duur?',
		politicianName: 'Jan Jansen'
	};

	test('names the politician, the question and the link on Mastodon', () => {
		expect(composePost(question, 'mastodon', url)).toBe(
			`Jan Jansen heeft een vraag beantwoord op VraagHetZe:\n\n“Waarom is de trein zo duur?”\n\n${url}`
		);
	});

	test('leaves the link out on Bluesky, where it is a card below the post', () => {
		expect(composePost(question, 'bluesky', url)).toBe(
			'Jan Jansen heeft een vraag beantwoord op VraagHetZe:\n\n“Waarom is de trein zo duur?”'
		);
	});

	test('adds the fraction after the politician', () => {
		const text = composePost({ ...question, politicianFraction: 'VVD' }, 'bluesky', url);

		expect(text.startsWith('Jan Jansen (VVD) heeft een vraag beantwoord')).toBe(true);
	});

	// 640 graphemes, too long for both networks
	const longQuestion = { ...question, title: 'Waarom 🚆 '.repeat(80) };

	test('shortens a long title so the post fits in 300 graphemes on Bluesky', () => {
		const text = composePost(longQuestion, 'bluesky', url);

		expect(graphemeLength(text)).toBeLessThanOrEqual(MAX_POST_GRAPHEMES.bluesky);
		expect(graphemeLength(text)).toBeGreaterThan(MAX_POST_GRAPHEMES.bluesky - 10);
		expect(text.endsWith('…”')).toBe(true);
	});

	test('shortens a long title so the post fits in 500 graphemes on Mastodon, keeping the whole link', () => {
		const text = composePost(longQuestion, 'mastodon', url);

		expect(graphemeLength(text)).toBeLessThanOrEqual(MAX_POST_GRAPHEMES.mastodon);
		expect(graphemeLength(text)).toBeGreaterThan(MAX_POST_GRAPHEMES.mastodon - 10);
		expect(text).toContain('…”');
		expect(text.endsWith(url)).toBe(true);
	});
});

describe('buildBlueskyRecord', () => {
	test('to create a link in a Bluesky post you need to specify which bytes need to be linked, this test checks for tricky situations when counting JavaScript bytes differ from UTF-8 bytes', () => {
		const text = `Jan “Ångström” 🚆\n\n${url}`;
		const record = buildBlueskyRecord(text, url, new Date('2026-12-03T12:00:00Z'), {
			title: 'Waarom is de trein zo duur?',
			description: 'Beste vraagsteller,'
		});

		const bytes = new TextEncoder().encode(text);
		const { byteStart, byteEnd } = record.facets[0].index;
		expect(new TextDecoder().decode(bytes.slice(byteStart, byteEnd))).toBe(url);
		expect(record.facets[0].features[0]).toEqual({
			$type: 'app.bsky.richtext.facet#link',
			uri: url
		});
		expect(record.createdAt).toBe('2026-12-03T12:00:00.000Z');
	});
});

describe('cardImage', () => {
	test('crops the photo to a circle with a white ring, at its own size', async () => {
		const photo = await sharp({
			create: { width: 256, height: 256, channels: 3, background: '#ff0000' }
		})
			.webp()
			.toBuffer();

		const image = sharp(await cardImage(photo));
		const { width, height, format } = await image.metadata();
		expect({ width, height, format }).toEqual({
			width: CARD_IMAGE_WIDTH,
			height: CARD_IMAGE_HEIGHT,
			format: 'jpeg'
		});

		const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
		const pixel = (x: number, y: number) => {
			const offset = (y * info.width + x) * 3;
			return [...data.subarray(offset, offset + 3)];
		};
		const close = (actual: number[], expected: number[]) =>
			actual.every((value, index) => Math.abs(value - expected[index]) < 12);

		const [cx, cy] = [CARD_IMAGE_WIDTH / 2, CARD_IMAGE_HEIGHT / 2];
		const background = [0x3d, 0x15, 0x35];
		expect(close(pixel(5, 5), background)).toBe(true);
		// the photo fills the circle at its own size: 128 pixels from the centre
		expect(close(pixel(cx, cy), [255, 0, 0])).toBe(true);
		expect(close(pixel(cx - 124, cy), [255, 0, 0])).toBe(true);
		// the white ring just outside it
		expect(close(pixel(cx - 131, cy), [255, 255, 255])).toBe(true);
		// the photo's corners are cut off
		expect(close(pixel(cx - 120, cy - 120), background)).toBe(true);
	});
});

describe('createTid', () => {
	test('creates a 13 character Bluesky record key that sorts by time', () => {
		const earlier = createTid(Date.UTC(2026, 0, 1));
		const later = createTid(Date.UTC(2026, 0, 2));

		expect(earlier).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/);
		expect(earlier < later).toBe(true);
	});
});
