import * as moderation from '$lib/server/moderation';
import { parsePagination } from '$lib/pagination';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent, url }) => {
	const parentData = await parent();
	const inboxStatusSelect = parentData.query.inboxStatusSelect;
	const pagination = parsePagination(url);
	const inbox = await moderation.listInbox(pagination, inboxStatusSelect);
	return { ...inbox, ...pagination };
};
