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
Beste {askerName},

Je vraag "{questionTitle}" is beantwoord door {politicianName}. Je kunt het antwoord lezen op {@html questionUrl}

VraagHetZe is een initiatief van stichting Open State Foundation. Je kunt ons steunen via https://openstate.eu/doneren/

Met vriendelijke groet,

Het VraagHetZe-team
