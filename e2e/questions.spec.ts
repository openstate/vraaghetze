import { expect, test } from './fixtures';
import { testAsker, testFollower, testPoliticianUser } from './data';
import { createQuestion, follow, e2eTestBeforeEach } from './test-utils';
import { DAY_MS, SEND_POLITICIAN_REMINDER_AFTER_DAYS } from '$lib/general';

test.beforeEach(async ({ page }) => {
	await e2eTestBeforeEach(page);
});

test('indicates that a reminder has been sent', async ({ page }) => {
	const dateAsked = new Date(Date.now() - (SEND_POLITICIAN_REMINDER_AFTER_DAYS + 1) * DAY_MS);
	const question = await createQuestion(testAsker, testPoliticianUser, {
		status: 'approved',
		createdAt: dateAsked,
		referenceDate: dateAsked,
		remindedAt: new Date()
	});

	await page.goto('/vragen');
	await expect(page.getByRole('heading', { name: 'Vragen & Antwoorden' })).toBeVisible();
	await expect(page.getByText(question.title)).toBeVisible();
	await expect(page.getByText('Wacht op antwoord van')).toBeVisible();
	await expect(page.getByText('Herinnering gestuurd op')).toBeVisible();
});

test('shows number of followers', async ({ page }) => {
	const questionNoFollowers = await createQuestion(testAsker, testPoliticianUser, {
		title: 'A question without followers',
		status: 'approved'
	});
	const questionFollowers = await createQuestion(testAsker, testPoliticianUser, {
		title: 'A question with followers',
		status: 'approved'
	});
	await follow(questionFollowers.id, testFollower.id);

	await page.goto('/vragen');
	await expect(page.getByRole('heading', { name: 'Vragen & Antwoorden' })).toBeVisible();
	const questionNoFollowerTag = page.locator('article', { hasText: questionNoFollowers.title });
	await expect(
		questionNoFollowerTag.getByTitle('geïnteresseerd in het antwoord op deze vraag')
	).not.toBeVisible();
	const questionFollowerTag = page.locator('article', { hasText: questionFollowers.title });
	await expect(
		questionFollowerTag.getByTitle(
			'Er zijn 2 personen geïnteresseerd in het antwoord op deze vraag'
		)
	).toBeVisible();
});
