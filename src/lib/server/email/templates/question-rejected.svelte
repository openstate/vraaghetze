<script lang="ts">
  /* eslint-disable svelte/no-at-html-tags */
  type Props = {
    askerName: string;
    politicianName: string;
    questionTitle: string;
    questionBody: string;
    moderationUrl: string;
    rejectionReasons: string[];
  };
	let { askerName, politicianName, questionTitle, questionBody, moderationUrl, rejectionReasons }: Props = $props();
</script>
<svelte:options preserveWhitespace={true} />
<p>Beste {askerName},</p>

<p>Bedankt voor je vraag "{questionTitle}" aan {politicianName} op VraagHetZe met als inhoud:<br>
----------<br>
{questionBody}<br>
----------
</p>

<p>Na controle voldoet je vraag helaas niet aan onze moderatierichtlijnen om de volgende redenen:</p>

<p>
{#each rejectionReasons as reason (reason)}
- {reason}<br>
{/each}
</p>

<p>Je bent van harte welkom om een nieuwe vraag te stellen. Houd daarbij rekening met ons richtlijnen ({@html moderationUrl}), dan is de kans groter dat je vraag wél wordt doorgestuurd naar een Kamerlid.</p>

<p>Heb je vragen over deze beslissing? Neem gerust contact met ons op via contact@openstate.eu.</p>

<p>Met vriendelijke groet,</p>

<p>Het VraagHetZe-team</p>
