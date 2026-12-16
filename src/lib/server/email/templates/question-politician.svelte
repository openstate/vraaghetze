<script lang="ts">
  /* eslint-disable svelte/no-at-html-tags */
  type Props = {
    askerName: string;
    politicianName: string;
    questionTitle: string;
    questionBody: string;
    questionUrl: string;
    replyTo: string;
  };
	let { askerName, politicianName, questionTitle, questionBody, questionUrl, replyTo }: Props = $props();
</script>
<p>Beste {politicianName},</p>

<p>{askerName} stelt u via VraagHetZe de volgende vraag:</p>

<p>
----------<br>
Onderwerp: {questionTitle}<br>
{questionBody}<br>
----------
</p>

<p>U kunt antwoorden door simpelweg deze e-mail te beantwoorden of door uw antwoord te sturen naar {replyTo}</p>

<p>Uw antwoord wordt eerst door onze moderatoren gecontroleerd en verschijnt daarna openbaar bij de vraag op VraagHetZe ({@html questionUrl}).</p>

<p>Met vriendelijke groet,</p>

<p>Het VraagHetZe-team</p>
