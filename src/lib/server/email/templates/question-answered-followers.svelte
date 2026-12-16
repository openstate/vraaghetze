<script lang="ts">
  /* eslint-disable svelte/no-at-html-tags */
  type Props = {
    followerName: string;
    politicianName: string;
    questionTitle: string;
    questionUrl: string;
  };
	let { followerName, politicianName, questionTitle, questionUrl }: Props = $props();
</script>
<p>
Beste {followerName},
</p>

<p>
De vraag "{questionTitle}" die je volgt is beantwoord door {politicianName}. Je kunt het antwoord lezen op {@html questionUrl}
</p>

<p>
VraagHetZe is een initiatief van stichting Open State Foundation. Je kunt ons steunen via https://openstate.eu/doneren/
</p>

<p>Met vriendelijke groet,</p>

<p>Het VraagHetZe-team</p>
