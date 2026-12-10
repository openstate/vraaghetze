<script lang="ts">
	import ModerationDialog from '$lib/components/moderation-dialog.svelte';
	import { rejectionReasons } from '$lib/moderation.js';
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import Button from '$lib/components/button.svelte';
	import SelectPolitician from '$lib/components/select-politician.svelte';
	import type { CommissionsType, PoliticiansType } from '$lib/politicians';
	import type { ModerationActionDetailsType } from '$lib/server/db/app.schema';
	import SimilarQuestion from './[id]/vergelijkbaar/similar-question.svelte';
	import type { ListQuestionQueueType } from '$lib/server/moderation';
	import type { SimilarType } from '$lib/server/questions';
	import QuestionBody from './question-body.svelte';
	import type { ActionData as QuestionListActionData } from './$types';
	import QuestionRedacting from './question-redacting.svelte';

	export type BasicQuestionProps = {
		question: ListQuestionQueueType;
	}

	type Props = BasicQuestionProps & {
		moderationActions: ModerationActionDetailsType[];
		politicians: PoliticiansType[];
		commissions: CommissionsType[];
		form: QuestionListActionData;
	};

	const { question, moderationActions, politicians, commissions, form }: Props = $props();
	let note = $state('');
	const inputClass =
		'rounded border bg-white border-osf-canvas-200 px-3 py-2 focus:border-osf-violet-500 focus:outline-none';

	let selectedRejections = $state([] as string[]);
	let editingNote: boolean = $derived.by(() => {
		return note !== '';
	});

	let changePoliticianState: 'select' | 'confirm' = $state('select');

	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	const hrefForPolitician = (slug: string) => {
		return '#top';
	};

	let selectedPolitician = $derived(question.politicianSlug);

	let isOpenApproved = $state(false);

	let similarQuestions: SimilarType[] = $state([]);

	let redacting = $state(false);

	const redactStart = (event: Event) => {
		event.preventDefault();
		redacting = true;
	}

	const cancelRedact = (event: Event) => {
		event.preventDefault();
		redacting = false;
	}

	let startSearchTexts = [''];
	let startReplaceTexts = ['<verwijderd>'];
	let formRelevant = $derived(form?.questionId == question.id && form?.redactedBody);
	let redactedBody = $derived(formRelevant ? form?.redactedBody : question.body);
	let searchTexts = $derived((formRelevant && form?.searchTexts) ? form?.searchTexts : startSearchTexts);
	let replaceTexts = $derived((formRelevant && form?.replaceTexts) ? form?.replaceTexts : startReplaceTexts);
	let errorText = $derived(form?.questionId == question.id && form?.error);

	$effect(() => {
		if (isOpenApproved) {
			const url = resolve(`/modereren/vragen/${question.id}/vergelijkbaar`);
			fetch(url).then((response) => {
				response.json().then((value) => {
					similarQuestions = value;
				});
			});
		}
	});

	const selectedHandler = (slug: string) => {
		selectedPolitician = slug;
		changePoliticianState = 'confirm';
	};
</script>

<article class="overflow-hidden rounded bg-osf-canvas-100">
	{#if !redacting || form?.redacted}
		<QuestionBody {question} {moderationActions} />
	{/if}

	<hr class="mx-5 border-osf-canvas-200" />

	<form method="POST" use:enhance class="grid gap-4 p-5">
		<input type="hidden" name="questionId" value={question.id} />
		<input type="hidden" name="rejectionReason" value={selectedRejections} />

		{#if redacting && !form?.redacted}
			<QuestionRedacting {question} {redactedBody} bind:searchTexts={searchTexts} bind:replaceTexts={replaceTexts} />
			<input type="hidden" name="searchTexts" value={JSON.stringify(searchTexts)} />
			<input type="hidden" name="replaceTexts" value={JSON.stringify(replaceTexts)} />

			<div class="flex grow justify-between">
				<div class="flex grow basis-1 gap-5">
					<Button type="submit" name="action" value="cancel" variant="secondary" onclick={cancelRedact}>Annuleren</Button>
					<Button type="submit" name="action" value="preview" variant="secondary">Preview</Button>
				</div>
				<div>
					<Button type="submit" name="action" value="redact" variant="primary">Opslaan</Button>
				</div>
			</div>
		{:else}
			<label class="grid gap-1.5">
				<span class="text-sm font-medium">Interne notitie (optioneel)</span>
				<textarea name="note" rows="2" class={inputClass} bind:value={note}></textarea>
			</label>

			{#if errorText}
				<p class="mb-4 text-sm text-osf-shocking-pink">{errorText}</p>
			{/if}

			<div class="flex flex-wrap gap-2">
				{#if !editingNote}
					<ModerationDialog
						title="Bevestigen"
						triggerTitle="Keur goed"
						triggerVariant="primary"
						actionValue="approved"
						wide={true}
						bind:isOpen={isOpenApproved}
					>
						{#if similarQuestions.length > 0}
							<h2 class="mb-2 font-serif text-xl">Let op: er zijn vergelijkbare vragen gevonden</h2>
							<ul class="grid gap-3">
								{#each similarQuestions as similarQuestion (similarQuestion.slug)}
									<SimilarQuestion question={similarQuestion} />
								{/each}
							</ul>
						{/if}
						<p class="mt-4">
							Na goedkeuren zal de vraag naar het Kamerlid gestuurd worden. Weet je zeker dat je
							deze vraag wilt goedkeuren?
						</p>
					</ModerationDialog>
					<ModerationDialog
						title="Geef reden(en) van afwijzing"
						triggerTitle="Wijs af"
						triggerVariant="secondary"
						actionValue="rejected"
						buttonDisabled={selectedRejections.length == 0}
					>
						{#each Object.entries(rejectionReasons) as [key, title] (key)}
							<label>
								<input type="checkbox" name="reasons" value={key} bind:group={selectedRejections} />
								<span class="ml-2 min-w-0 flex-1" {title}>{title}</span>
							</label>
						{/each}
					</ModerationDialog>
				{/if}
				<Button
					type="submit"
					name="action"
					value="note-added"
					variant="secondary"
					disabled={!editingNote}
					class={editingNote ? '' : 'disabled:opacity-40'}>Notitie opslaan</Button
				>

				{#if !editingNote}
					<Button type="submit" name="action" value="redactStart" variant="secondary" onclick={redactStart}>Redigeren...</Button>
					<ModerationDialog
						title="Selecteer ander Kamerlid om voor te stellen aan de vrager"
						triggerTitle="Kamerlid aanpassen"
						triggerVariant="secondary"
						actionValue="pending-wrong-politician"
						hideActionButton={changePoliticianState == 'select'}
						closeAfterSubmit={true}
					>
						{#if changePoliticianState == 'select'}
							<div class="max-h-[73vh] overflow-y-auto">
								<SelectPolitician
									{politicians}
									{commissions}
									politiciansPerPage={150}
									slugChosenPolitician={question.politicianSlug}
									{selectedHandler}
									{hrefForPolitician}
								/>
							</div>
						{:else}
							<input type="hidden" name="proposedPoliticianSlug" value={selectedPolitician} />
							<p>Bevestig het aanpassen van het Kamerlid naar {selectedPolitician}. De vrager ontvangt
								een e-mail om akkoord te gaan met het voorstel van wijziging, of om desgewenst bezwaar
								te maken (via e-mail). Als vrager akkoord is dan wordt de vraag daarmee automatisch
								goedgekeurd en naar het Kamerlid gestuurd.
							</p>
						{/if}
					</ModerationDialog>
				{/if}
			</div>
		{/if}
	</form>
</article>
