import { and, asc, eq } from 'drizzle-orm';
import { db, schema } from '$lib/server/db';
import type { CommissionsType, PoliticiansType } from '$lib/politicians';
import type { QuestionType } from './questions';
import { getProposedPoliticianModerationAction } from './moderation';

export const COMMISSION_KIND = 'Vaste commissies';

export async function listActiveWithCommissions() {
	const [active, seats] = await Promise.all([listActive(), activeCommissionSeats()]);

	const seatsByPolitician = Map.groupBy(seats, (seat) => seat.politicianId);

	return {
		politicians: active.map((politician) => ({
			...politician,
			commissions: (seatsByPolitician.get(politician.id) ?? []).map((seat) => seat.abbreviation)
		})) as PoliticiansType[],
		commissions: [...new Map(seats.map((seat) => [seat.abbreviation, seat.shortName]))].map(
			([abbreviation, shortName]) => ({ abbreviation, shortName })
		) as CommissionsType[]
	};
}

function listActive() {
	return db
		.select({
			id: schema.politician.id,
			slug: schema.politician.slug,
			acceptsQuestions: schema.politician.acceptsQuestions,
			fractionRole: schema.politician.fractionRole,
			name: schema.user.name,
			email: schema.user.email,
			fraction: schema.fraction.abbreviation,
			fractionName: schema.fraction.name
		})
		.from(schema.politician)
		.innerJoin(schema.user, eq(schema.politician.userId, schema.user.id))
		.innerJoin(schema.fraction, eq(schema.politician.fractionId, schema.fraction.id))
		.where(eq(schema.politician.isActive, true))
		.orderBy(asc(schema.user.name)); // as ListActiveType[]
}

function activeCommissionSeats() {
	return db
		.select({
			politicianId: schema.commissionMembership.politicianId,
			abbreviation: schema.commission.abbreviation,
			shortName: schema.commission.shortName
		})
		.from(schema.commissionMembership)
		.innerJoin(
			schema.politician,
			eq(schema.commissionMembership.politicianId, schema.politician.id)
		)
		.innerJoin(
			schema.commission,
			eq(schema.commissionMembership.commissionId, schema.commission.id)
		)
		.where(and(eq(schema.politician.isActive, true), eq(schema.commission.kind, COMMISSION_KIND)))
		.orderBy(asc(schema.commission.shortName));
}

export function activeCommissions() {
	return db
		.selectDistinct({
			shortName: schema.commission.shortName
		})
		.from(schema.commission)
		.innerJoin(
			schema.commissionMembership,
			eq(schema.commissionMembership.commissionId, schema.commission.id)
		)
		.innerJoin(
			schema.politician,
			eq(schema.commissionMembership.politicianId, schema.politician.id)
		)
		.where(and(eq(schema.politician.isActive, true), eq(schema.commission.kind, COMMISSION_KIND)))
		.orderBy(asc(schema.commission.shortName));
}

const politicianFields = {
	id: schema.politician.id,
	slug: schema.politician.slug,
	userId: schema.politician.userId,
	isActive: schema.politician.isActive,
	acceptsQuestions: schema.politician.acceptsQuestions,
	name: schema.user.name,
	email: schema.user.email,
	fractionRole: schema.politician.fractionRole,
	fractionId: schema.fraction.id,
	fraction: schema.fraction.abbreviation,
	fractionName: schema.fraction.name,
	fractionSlug: schema.fraction.slug
};

export type PoliticianType = Awaited<ReturnType<typeof bySlug>>;
export async function bySlug(slug: string) {
	const [politician] = await db
		.select(politicianFields)
		.from(schema.politician)
		.innerJoin(schema.user, eq(schema.politician.userId, schema.user.id))
		.innerJoin(schema.fraction, eq(schema.politician.fractionId, schema.fraction.id))
		.where(eq(schema.politician.slug, slug))
		.limit(1);

	return politician;
}

export async function getPolitician(userId: string) {
	const [politician] = await db
		.select(politicianFields)
		.from(schema.politician)
		.innerJoin(schema.user, eq(schema.politician.userId, schema.user.id))
		.innerJoin(schema.fraction, eq(schema.politician.fractionId, schema.fraction.id))
		.where(eq(schema.user.id, userId))
		.limit(1);

	return politician;
}

export async function updateAcceptsQuestions(politicianId: string, value: boolean) {
	await db
		.update(schema.politician)
		.set({ acceptsQuestions: value })
		.where(eq(schema.politician.id, politicianId));
}

export function commissionsForPolitician(politicianId: string) {
	return db
		.select({
			abbreviation: schema.commission.abbreviation,
			name: schema.commission.name,
			shortName: schema.commission.shortName
		})
		.from(schema.commissionMembership)
		.innerJoin(
			schema.commission,
			eq(schema.commissionMembership.commissionId, schema.commission.id)
		)
		.where(
			and(
				eq(schema.commissionMembership.politicianId, politicianId),
				eq(schema.commission.kind, COMMISSION_KIND)
			)
		)
		.orderBy(asc(schema.commission.shortName));
}

export async function photoBySlug(slug: string) {
	const [row] = await db
		.select({ image: schema.user.image })
		.from(schema.politician)
		.innerJoin(schema.user, eq(schema.politician.userId, schema.user.id))
		.where(eq(schema.politician.slug, slug))
		.limit(1);

	return row?.image ?? null;
}

export async function getPoliticiansForChange(question: Pick<QuestionType, 'id' | 'assigneeSlug'>) {
	const currentPolitician = await bySlug(question.assigneeSlug);

	const moderationAction = await getProposedPoliticianModerationAction(question);

	const proposedPolitician = await bySlug(
		moderationAction.meta?.proposedPoliticianSlug ?? ''
	);

	return { currentPolitician, moderationAction, proposedPolitician };
}