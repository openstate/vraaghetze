<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { enhance } from '$app/forms';
	import Button from '$lib/components/button.svelte';
	import { resolve } from '$app/paths';
	import type { QuestionStatus } from '$lib/moderation';

	export type FollowActionType = 'follow' | 'unfollow';

	type Props = {
		followers: number;
		isFollowing: boolean;
		isSignedIn: boolean;
		canFollow: boolean;
		questionStatus: QuestionStatus | undefined;
		// forms cannot be nested, so when on the questions list we don't use a form here but call buttonClicked
		buttonClicked?: (action: FollowActionType) => void;
	};

	let {
		followers,
		isFollowing,
		isSignedIn,
		canFollow,
		questionStatus,
		buttonClicked
	}: Props = $props();

	const followerLabel = $derived(followers <= 1 ? 'volgen' : `${followers} volgers`);

	const followersTitle = $derived(
		questionStatus == 'answered'
			? `Er waren ${followers} personen geïnteresseerd in het antwoord op deze vraag.`
			: followers <= 1
				? ''
				: `Er zijn ${followers} personen geïnteresseerd in het antwoord op deze vraag.`
	);
	const followAction = $derived(
		canFollow
			? (isFollowing ? `${followersTitle} Klik om deze vraag te ontvolgen.` : `${followersTitle} Klik om deze vraag te volgen.`)
			: questionStatus == 'answered' && isFollowing
				? `Je volgde deze vraag. ${followersTitle}`
				: `${followersTitle}`
	);
</script>
{#if !canFollow}
	{#if followers > 1}
		<Button
			variant={isFollowing ? 'primary' : 'secondary'}
			icon="mdi--bell-outline"
			disabled
			title={followAction}
			aria-label={followAction}
		>
			{followerLabel}
		</Button>
	{/if}
{:else if !isSignedIn}
	<Dialog.Root>
		<Dialog.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					variant="secondary"
					icon="mdi--bell-outline"
					title={followAction}
					aria-label={followAction}
				>
					{followerLabel}
				</Button>
			{/snippet}
		</Dialog.Trigger>

		<Dialog.Portal>
			<Dialog.Overlay class="fixed inset-0 z-40 bg-osf-violet-900/40" />

			<Dialog.Content
				class="fixed top-1/2 left-1/2 z-50 grid w-[min(30rem,calc(100vw-3rem))] -translate-x-1/2 -translate-y-1/2 gap-4 rounded border border-osf-canvas-200 bg-osf-neutral-50 p-6"
			>
				<div class="flex items-start justify-between gap-4">
					<Dialog.Title class="font-serif text-2xl">Volg deze vraag</Dialog.Title>

					<Dialog.Close
						aria-label="Sluiten"
						class="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-osf-canvas-500 hover:bg-osf-canvas-100 hover:text-osf-violet-900"
					>
						<span class="iconify size-5 mdi--close"></span>
					</Dialog.Close>
				</div>

				<Dialog.Description class="text-osf-canvas-600">
					Als je een vraag volgt ontvang je een mail zodra de vraag beantwoord is. Het volgen van
					vragen is alleen mogelijk met een account. Klik de knop hieronder om in te loggen of een
					account aan te maken.
				</Dialog.Description>
				<Button href={resolve('/inloggen')} variant="primary" icon="mdi--arrow-right">
					Inloggen/Registreren
				</Button>
			</Dialog.Content>
		</Dialog.Portal>
	</Dialog.Root>
{:else if buttonClicked}
	<Button
		type="submit"
		variant={isFollowing ? 'primary' : 'secondary'}
		icon={isFollowing ? 'mdi--bell' : 'mdi--bell-outline'}
		title={followAction}
		aria-label={followAction}
		onclick={() => buttonClicked(isFollowing ? 'unfollow' : 'follow')}
	>
		{followerLabel}
	</Button>
{:else}
	<form method="POST" action={isFollowing ? '?/ontvolgen' : '?/volgen'} use:enhance>
		<Button
			type="submit"
			variant={isFollowing ? 'primary' : 'secondary'}
			icon={isFollowing ? 'mdi--bell' : 'mdi--bell-outline'}
			title={followAction}
			aria-label={followAction}
		>
			{followerLabel}
		</Button>
	</form>
{/if}
