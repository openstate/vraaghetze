<script lang="ts">
  /* eslint-disable svelte/no-at-html-tags */
  type Props = {
    url: string;
    valid: number;
  };
	let { url, valid }: Props = $props();
</script>
<p>Beste vrager,</p>

<p>Met dit e-mailadres is een vraag gesteld op VraagHetZe.</p>

<p>Was jij dat? Bevestig je vraag via deze link: {@html url}  Deze link is {valid} dagen geldig.</p>

<p>Was je dat niet? Dan hoef je niets te doen, de vraag zal genegeerd worden.</p>

<p>Met vriendelijke groet,</p>

<p>Het VraagHetZe-team</p>
