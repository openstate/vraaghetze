<script lang="ts">
  /* eslint-disable svelte/no-at-html-tags */
  type Props = {
    url: string;
  };
	let { url }: Props = $props();
</script>
<p>Beste volger,</p>

<p>Met dit e-mailadres is aangegeven dat je een vraag op VraagHetZe wilt volgen.</p>

<p>Was jij dat? Bevestig via deze link en druk daarna op de bel bij de vraag: {@html url}</p>

<p>Was je dat niet? Dan hoef je niets te doen, het verzoek zal genegeerd worden.</p>

<p>Met vriendelijke groet,</p>

<p>Het VraagHetZe-team</p>
