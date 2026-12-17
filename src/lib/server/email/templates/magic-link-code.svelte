<script lang="ts">
  /* eslint-disable svelte/no-at-html-tags */
  type Props = {
    code: string;
  };
	let { code }: Props = $props();
</script>
<p>Beste gebruiker,</p>

<p>Hierbij de code om in te loggen: {@html code}</p>

<p>Als je geen inlogcode hebt aangevraagd kun je deze e-mail negeren.</p>

<p>Met vriendelijke groet,</p>

<p>Het VraagHetZe-team</p>
