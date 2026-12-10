<script lang="ts">
	import OneQuestion from './one-question.svelte';

	let { data, form } = $props();
</script>

{#if form?.error}
	<p class="mb-4 text-sm text-osf-shocking-pink">{form.error}</p>
{/if}

{#if data.queue.length === 0}
	<p class="text-osf-canvas-500">Geen vragen in de wachtrij.</p>
{:else}
	<ul class="grid gap-3">
		{#each data.queue as entry (entry.question.id)}
			<li>
				<OneQuestion
				question={entry.question}
				moderationActions={entry.moderationActions}
				politicians={data.politicians}
				commissions={data.commissions}
				{form}
				/>
			</li>
		{/each}
	</ul>
{/if}
