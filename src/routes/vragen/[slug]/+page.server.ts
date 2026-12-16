import { error, fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import * as follows from '$lib/server/follows';
import * as questions from '$lib/server/questions';
import * as politicians from '$lib/server/politicians';
import type { Actions, PageServerLoad } from './$types';
import { automatedPoliticianChange } from '$lib/server/moderation';
import type { UserType } from '$lib/server/auth';
import type { schema } from '$lib/server/db';
import { slugify } from '$lib/server/utils/slug';
import { getPoliticiansForChange } from '$lib/server/politicians';

const RELATED_QUESTIONS = 3;

type getPoliticianChangeInfoType = {
	user?: UserType;
	slug: string;
};

type getPoliticianChangeInfoReturnType = {
	user?: UserType;
	question?: questions.QuestionType;
	currentPolitician?: politicians.PoliticianType;
	moderationAction?: typeof schema.moderationAction.$inferSelect;
	proposedPolitician?: politicians.PoliticianType;
};

const getPoliticianChangeInfo = async ({
	user,
	slug
}: getPoliticianChangeInfoType): Promise<getPoliticianChangeInfoReturnType> => {
	if (!user) return {};
	const viewerId = user?.id ?? null;
	const viewerRole = user?.role ?? null;

	const result = await questions.forSlugPage(slug, viewerId, viewerRole);
	if (!result.question || result.question.status !== 'pending-wrong-politician') return { user };
	const question = result.question;

	const { currentPolitician, moderationAction, proposedPolitician } = await getPoliticiansForChange(question)

	return { user, question, currentPolitician, moderationAction, proposedPolitician };
};

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const viewerId = locals.user?.id ?? null;
	const viewerRole = locals.user?.role ?? null;

	const slug = slugify(params.slug); // Early links sent out were followed by a . ('dot') - this ensure that the question is found
	let doel = url.searchParams.get('doel');
	if (doel) doel = doel.replace(/\.$/, ''); // Same as for slug

	const result = await questions.forSlugPage(slug, viewerId, viewerRole);
	if (!result.question) {
		if (locals.user) error(404, 'Vraag niet gevonden');
		else return redirect(307, `/inloggen?returnTo=${encodeURIComponent(url.toString())}`);
	}

	let acceptPoliticianChange = doel === 'kamerlid_wijzigen';
	let proposedPoliticianName: string | undefined = undefined;
	if (acceptPoliticianChange) {
		const { user, question, currentPolitician, moderationAction, proposedPolitician } =
			await getPoliticianChangeInfo({ user: locals.user, slug });
		if (!user || !question || !currentPolitician || !moderationAction || !proposedPolitician)
			acceptPoliticianChange = false;
		proposedPoliticianName = proposedPolitician?.name;
	}
	const needsConfirm = viewerId ? await questions.pendingConfirmation(slug, viewerId) : null;
	const { followers, isFollowing } = await follows.countForQuestion(result.question.id, viewerId);

	const banner =
		// matches if the user has to confirm a politician change
		acceptPoliticianChange
			? 'accept-politician-change'
			: // matches if the visitor still has to confirm they asked this question
				needsConfirm
				? 'needs-confirm'
				: // matches if they just confirmed it through the link in their mail
					needsConfirm === false && doel === 'bevestigen'
					? 'verified'
					: // matches if they came back from the follow mail but have not pressed the bell yet
						doel === 'volgen' && !isFollowing
						? 'follow'
						: null;

	return {
		...result,
		followers,
		isFollowing,
		related: await questions.relatedTo(slug, RELATED_QUESTIONS),
		banner,
		proposedPoliticianName: proposedPoliticianName,
		meta: { title: result.question.title }
	};
};

const choiceSchema = z.object({ keuze: z.enum(['ja', 'nee']) });

export const actions = {
	bevestigen: async ({ params, locals, request }) => {
		if (!locals.user) error(401, 'Log in om je vraag te bevestigen.');

		const slug = slugify(params.slug); // Early links sent out were followed by a . ('dot') - this ensures that the question is found

		const parsed = choiceSchema.safeParse(Object.fromEntries(await request.formData()));
		if (!parsed.success) return fail(400, { error: true });

		if (parsed.data.keuze === 'nee') {
			const disowned = await questions.disownQuestion(slug, locals.user.id);
			if (!disowned) error(404, 'Vraag niet gevonden');
			redirect(303, '/');
		}

		const claimed = await questions.claimQuestion(slug, locals.user.id);
		if (!claimed) error(404, 'Vraag niet gevonden');

		return { confirmed: true };
	},
	volgen: async ({ params, locals }) => {
		if (!locals.user) error(401, 'Log in om deze vraag te volgen.');

		const slug = slugify(params.slug); // Early links sent out were followed by a . ('dot') - this ensures that the question is found

		const followed = await follows.follow(slug, locals.user.id);

		if ('error' in followed) {
			if (followed.error === 'unknown-question') error(404, 'Vraag niet gevonden');

			return fail(400, {
				error:
					followed.error === 'own-question'
						? 'Je krijgt automatisch bericht zodra je eigen vraag beantwoord is.'
						: 'Deze vraag is al beantwoord.'
			});
		}

		const { followers, isFollowing } = await follows.countForQuestionslug(slug, locals.user.id);
		return { followed: true, followers, isFollowing} ;
	},
	ontvolgen: async ({ params, locals }) => {
		if (!locals.user) error(401, 'Log in om deze vraag niet meer te volgen.');

		const slug = slugify(params.slug); // Early links sent out were followed by a . ('dot') - this ensures that the question is found

		const unfollowed = await follows.unfollow(slug, locals.user.id);

		if ('error' in unfollowed) {
			return fail(400, {
				error:
					unfollowed.error === 'already-answered'
						? 'Deze vraag is al beantwoord.'
						: 'Er is een onbekende fout opgetreden.'
			});
		}

		const { followers, isFollowing } = await follows.countForQuestionslug(slug, locals.user.id);
		return { unfollowed: true, followers, isFollowing };
	},
	kamerlid_wijzigen: async ({ params, locals, request }) => {
		const slug = slugify(params.slug); // Early links sent out were followed by a . ('dot') - this ensures that the question is found

		const { user, question, currentPolitician, moderationAction, proposedPolitician } =
			await getPoliticianChangeInfo({ user: locals.user, slug });
		if (!user) error(401, 'Log in om het Kamerlid te wijzigen.');
		if (!question) error(404, 'Vraag niet gevonden');
		if (!currentPolitician) error(404, 'Kamerlid niet gevonden');
		if (!moderationAction) error(404, 'Vraagvoorstel niet gevonden');
		if (!proposedPolitician) error(404, 'Voorgesteld Kamerlid niet gevonden');
		if (!proposedPolitician.acceptsQuestions) {
			return fail(400, {
				error: 'Dit Kamerlid heeft ervoor gekozen niet openbaar antwoord te geven via VraagHetZe.'
			});
		}

		const parsed = choiceSchema.safeParse(Object.fromEntries(await request.formData()));
		if (!parsed.success) return fail(400, { error: 'Er is een onbekende fout opgetreden.' });

		const accepted = parsed.data.keuze === 'ja';

		if (accepted) {
			// Note that besides the author, also a moderator or an admin can accept the politician change (e.g. after an e-mail by the asker).
			// In all cases, we use the moderator that proposed the politician as the moderator for this question.
			// If a moderator or admin accepts the change, it is mentioned in the moderation note.
			await automatedPoliticianChange({
				question,
				moderationAction,
				currentPolitician,
				proposedPolitician,
				acceptedBy: question.isAsker ? '' : user.name
			});
			return { politician_changed: true };
		}
	}
} satisfies Actions;
