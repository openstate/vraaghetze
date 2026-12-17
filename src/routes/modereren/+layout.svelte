<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { Tabs } from 'bits-ui';
	import Page from '$lib/components/page.svelte';
	import { inboxStatusTitles, type questionStatusPillsType } from '$lib/moderation';
	import { SearchForm } from '$lib/search-form.svelte';
	import { questionStatusPills } from '$lib/components/status-pill.svelte';

	let { children, data } = $props();

	const search = new SearchForm({ term: () => '' });

	const tabs = $derived([
		{
			value: 'vragen',
			label: `Vragen (${data.queues.questions})`,
			href: resolve('/modereren/vragen')
		},
		{
			value: 'antwoorden',
			label: `Antwoorden (${data.queues.answers})`,
			href: resolve('/modereren/antwoorden')
		},
		{ value: 'archief', label: 'Archief', href: resolve('/modereren/archief') },
		{ value: 'inbox', label: 'Inbox', href: resolve('/modereren/inbox') },
		{ value: 'outbox', label: 'Outbox', href: resolve('/modereren/outbox') }
	]);

	type questionsOptionType = Extract<questionStatusPillsType, 'pending' | 'pending-wrong-politician'> | '';
	const questionsTitles = (option: questionsOptionType) => {
		if (option === '') {
			return 'Alles';
		} else {
			return questionStatusPills[option].label;
		}
	};

	type archiveOptionType = questionStatusPillsType | '';
	const archiveTitles = (option: archiveOptionType) => {
		if (option === '') {
			return 'Alles';
		} else {
			return questionStatusPills[option].label;
		}
	};

	const inboxTitles = {'': 'Alles', ...inboxStatusTitles(true)};

	const currentTab = $derived(page.url.pathname.split('/')[2] ?? 'vragen');
</script>

<Page width="wide">
	<h1 class="mb-8 font-serif text-4xl">Moderatie</h1>

	<div class="flex gap-8 align-middle">
		<Tabs.Root
			value={currentTab}
			onValueChange={(value) => {
				const href = tabs.find((tab) => tab.value === value)?.href ?? tabs[0].href;
				const perPage = page.url.searchParams.get('per');
				// eslint-disable-next-line svelte/no-navigation-without-resolve
				goto(perPage ? `${href}?per=${perPage}` : href, { keepFocus: true, noScroll: true });
			}}
		>
			<Tabs.List class="tabs_list mb-8 flex gap-1 rounded bg-osf-canvas-100 p-1">
				{#each tabs as tab (tab.value)}
					<Tabs.Trigger
						value={tab.value}
						class="cursor-pointer rounded-sm px-4 py-1.5 font-mono text-sm font-medium data-[state=active]:bg-osf-violet-900 data-[state=active]:text-osf-canvas-50"
					>
						{tab.label}
					</Tabs.Trigger>
				{/each}
			</Tabs.List>
		</Tabs.Root>

		<form
			method="GET"
			bind:this={search.form}
			{...search.events}
			class=""
		>
		{#if currentTab == 'vragen'}
			<label class="flex items-center gap-2 text-sm text-osf-canvas-500 pt-1">
				Status
				<select
					name="questionsStatusSelect"
					value={data.query.questionsStatusSelect}
					class="rounded border border-osf-canvas-200 bg-transparent px-2 py-1 focus:border-osf-violet-500 focus:outline-none"
				>
					{#each data.sortOptionsQuestions as option (option)}
						<option
							value={option}
						>
							{questionsTitles(option)}
						</option>
					{/each}
				</select>
			</label>
		{:else if currentTab == 'archief'}
			<label class="flex items-center gap-2 text-sm text-osf-canvas-500 pt-1">
				Status
				<select
					name="archiveStatusSelect"
					value={data.query.archiveStatusSelect}
					class="rounded border border-osf-canvas-200 bg-transparent px-2 py-1 focus:border-osf-violet-500 focus:outline-none"
				>
					{#each data.sortOptionsArchive as option (option)}
						<option
							value={option}
						>
							{archiveTitles(option)}
						</option>
					{/each}
				</select>
			</label>
		{:else if currentTab == 'inbox'}
			<label class="flex items-center gap-2 text-sm text-osf-canvas-500 pt-1">
				Status
				<select
					name="inboxStatusSelect"
					value={data.query.inboxStatusSelect}
					class="rounded border border-osf-canvas-200 bg-transparent px-2 py-1 focus:border-osf-violet-500 focus:outline-none"
				>
					{#each data.sortOptionsInbox as option (option)}
						<option
							value={option}
						>
							{inboxTitles[option]}
						</option>
					{/each}
				</select>
			</label>
		{/if}
		</form>
	</div>

	{@render children()}
</Page>

<style>
	:global(.tabs_list) {
		width: fit-content;
	}
	@media screen and (max-width: 480px) {
		:global(.tabs_list) {
			width: auto;
			flex-wrap: wrap;
		}
	}
</style>
