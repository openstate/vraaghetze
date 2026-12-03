<script lang="ts">
	import AnswerModerating from '$lib/components/answer-moderating.svelte';
	import { flip } from 'svelte/animate';

	let { data, form } = $props();
</script>

{#if form?.error}
	<p class="mb-4 text-sm text-osf-shocking-pink">{form.error}</p>
{/if}

{#if data.queue.length === 0}
	<p class="text-osf-canvas-500">Geen antwoorden in de wachtrij.</p>
{:else}
	<ul class="grid gap-6">
		{#each data.queue as entry (entry.answer.id)}
			<li class="overflow-auto" animate:flip={{ duration: 1000 }}>
				<AnswerModerating answer={entry.answer} moderationActions={entry.moderationActions} politicians={data.politicians} commissions={data.commissions} {form} />
			</li>
		{/each}
	</ul>
{/if}
