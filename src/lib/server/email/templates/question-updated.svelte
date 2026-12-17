<script lang="ts">
  /* eslint-disable svelte/no-at-html-tags */
  type Props = {
    askerName: string;
    politicianName: string;
    questionTitle: string;
    questionUrl: string;
  };
	let { askerName, politicianName, questionTitle, questionUrl }: Props = $props();
</script>
<p>Beste {askerName},</p>

<p>Je vraag "{questionTitle}" heeft een voorlopig antwoord van {politicianName}.</p>

<p>Je kunt het antwoord lezen op {@html questionUrl} Dit is nog niet het definitieve
antwoord en is alleen door jou in te zien.</p>

<p>Met vriendelijke groet,</p>

<p>Het VraagHetZe-team</p>
