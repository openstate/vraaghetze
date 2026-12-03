<script lang="ts">
	import AnswerModerating from '$lib/components/answer-moderating.svelte';

	let { data, form } = $props();
	let answer = $derived(data.answer);
</script>

{#if form?.error}
	<p class="mb-4 text-sm text-osf-shocking-pink">{form.error}</p>
{/if}
<AnswerModerating {answer} moderationActions={[]} {form} />
