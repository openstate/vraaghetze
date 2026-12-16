<script lang="ts">
	import { resolve } from "$app/paths";
	import Avatar from "$lib/components/avatar.svelte";
	import DateTime from "$lib/components/date-time.svelte";
	import { formatDateLong } from "$lib/date-time";
	import type { ModerationActionDetailsType } from "$lib/server/db/app.schema";
	import type { ListQuestionQueueType } from "$lib/server/moderation";
	import OneModerationAction from "./one_moderation_action.svelte";

	type Props = {
		question: ListQuestionQueueType;
		moderationActions: ModerationActionDetailsType[];
	};

	const { question, moderationActions }: Props = $props();

  const questionHref = $derived.by(() => {
    if (question.status !== 'pending-wrong-politician') return;

    return resolve('/vragen/[slug]?doel=kamerlid_wijzigen', { slug: question.slug });
  });

</script>

<div class="p-5">
  <p class="text-sm text-osf-canvas-600">
    Vraag van {question.authorName} op {formatDateLong(question.createdAt)}
  </p>

  <p class="mt-3 font-serif text-xl/snug">
    {#if questionHref}
      <a
        href={questionHref}
        class='hover:underline'
      >
        {question.title}
      </a>

    {:else}
      {question.title}
    {/if}
  </p>

  <p class="mt-2 whitespace-pre-wrap text-osf-canvas-500">{question.body}</p>

  <div class="mt-4 flex items-center gap-3">
    <a
      href={resolve('/politici/[slug]', { slug: question.politicianSlug })}
      class="shrink-0"
      aria-hidden="true"
      tabindex="-1"
    >
      <Avatar
        size={40}
        name={question.politicianName}
        src={resolve('/politici/[slug]/foto', { slug: question.politicianSlug })}
      />
    </a>
    <p class="text-sm text-osf-canvas-600">
      Gesteld aan
      <a
        href={resolve('/politici/[slug]', { slug: question.politicianSlug })}
        class="hover:underline"
      >
        {question.politicianName}
        {#if question.fraction ?? question.fractionName}
          ({question.fraction ?? question.fractionName})
        {/if}
      </a>
    </p>
  </div>

  {#if moderationActions.length > 0}
    <hr class="mt-4 border-osf-canvas-200" />
    <p class="mt-4 text-sm font-medium">Moderatie geschiedenis</p>
    <table class="history table-auto text-sm">
      <tbody>
        {#if question.askerRemindedAt}
        <tr>
          <td><DateTime value={question.askerRemindedAt} time={true} /></td>
          <td colspan="3">Automatisch herinnering voorstel Kamerlid gestuurd</td>
        </tr>
        {/if}
        {#each moderationActions as moderationAction (moderationAction.id)}
          <OneModerationAction {moderationAction} />
        {/each}
      </tbody>
    </table>
  {/if}
</div>
