<script lang="ts">
  /* eslint-disable svelte/no-at-html-tags */
  type Props = {
    askerName: string;
    politicianName: string;
    proposedPoliticianName: string;
    questionTitle: string;
    approvalUrl: string;
    supportEmail: string;
    weeksUntilRemoval: number;
  };
	let { askerName, politicianName, proposedPoliticianName, questionTitle, approvalUrl, supportEmail, weeksUntilRemoval }: Props = $props();
</script>
<p>Beste {askerName},</p>

<p>
Hierbij een vriendelijke herinnering aan het voorstel om het Kamerlid van jouw vraag "{questionTitle}" aan {politicianName}
op VraagHetZe te wijzigen.
</p>

<p>
Je vraag is gesteld aan een Kamerlid die geen woordvoerder is op het onderwerp van jouw vraag.
Dit gebeurt regelmatig en wij proberen vanuit VraagHetZe hier een handje bij te helpen, zodat de vraag terecht komt bij
het Kamerlid dat inhoudelijk het beste kan reageren op jouw vraag.
We willen op deze manier Kamerleden ontlasten én daarmee de kans vergroten dat gebruikers een reactie op hun vraag krijgen.
</p>

<p>
Wij stellen voor jouw vraag aan {proposedPoliticianName} door te sturen, omdat dit Kamerlid verantwoordelijk is voor het
betreffende onderwerp binnen de fractie. Graag horen we of je ons toestemming geeft jouw vraag door te sturen naar het
juiste Kamerlid. Je kunt toestemming geven via de volgende link: {@html approvalUrl}
</p>

<p>
Mocht je heel bewust gekozen hebben jouw vraag aan {politicianName} te stellen, zouden we graag op ons e-mailadres
{supportEmail} een korte toelichting ontvangen over het waarom.
</p>

<p>Als er binnen {weeksUntilRemoval} weken geen reactie is geweest dan zal de vraag automatisch verwijderd worden.</p>

<p>Met vriendelijke groet,</p>

<p>Het VraagHetZe-team</p>
