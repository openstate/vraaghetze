<script lang="ts">
	import type { QuestionStatus } from "$lib/moderation";

	type Props = { followers: number, questionStatus: QuestionStatus };

	let { followers, questionStatus }: Props = $props();
	const followersTitle = $derived(
		questionStatus == 'answered'
			? `Er waren ${followers} personen geïnteresseerd in het antwoord op deze vraag`
			: `Er zijn ${followers} personen geïnteresseerd in het antwoord op deze vraag`
	);
</script>
{#if followers > 1}
  <span class="px-2 hover:bg-opacity-50 hover:bg-white hover:border h-full inline-block" title="{followersTitle}">
    <span class="iconify align-middle size-5 mdi--user-outline"></span>
    <span class="align-middle">{followers}</span>
  </span>
{/if}
