<script lang="ts">
  /* eslint-disable svelte/no-at-html-tags */
  type Props = {
    url: string;
  };
	let { url }: Props = $props();
</script>
<p>Beste gebruiker,</p>

<p>Je kunt inloggen via deze link: {@html url}</p>

<p>Als je geen inloglink hebt aangevraagd kun je deze e-mail negeren.</p>

<p>Met vriendelijke groet,</p>

<p>Het VraagHetZe-team</p>
