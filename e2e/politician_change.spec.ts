import { testAsker, testFraction, testModerator, testOtherFraction, testOtherPolitician, testOtherPoliticianUser, testPoliticianUser } from './data';
import { expect, signInAs, test } from './fixtures';
import { createQuestion, e2eTestBeforeEach, proposeOtherPolitician } from './test-utils';

test.beforeEach(async ({ page }) => {
  await e2eTestBeforeEach(page);
});

test('asker approving the proposed politician change', async ({ context, page }) => {
  const question = await createQuestion(testAsker, testPoliticianUser, {
    status: 'approved'
  });
  await proposeOtherPolitician(question.id, testModerator.id, { ...testOtherPolitician, ...testOtherPoliticianUser });
  const proposalMessage = `Voor deze vraag aan ${testPoliticianUser.name} (${testFraction.abbreviation}) is een andere politicus voorgesteld en is nog niet openbaar`;
  const changedMessage = `Wacht op antwoord van ${testOtherPoliticianUser.name} (${testOtherFraction.abbreviation})`

  await signInAs(context, testAsker.id);
  await page.goto(`/vragen/${question.slug}?doel=kamerlid_wijzigen`);

  await expect(page.getByRole('heading', { name: 'Vraag & Antwoord' })).toBeVisible();
	await expect(page.getByText(question.title)).toBeVisible();
	await expect(page.getByText(question.body)).toBeVisible();
	await expect(page.getByText(proposalMessage)).toBeVisible();
	await expect(page.getByText(changedMessage)).not.toBeVisible();

  await page.getByRole('button', { name: 'Ja, wijzig het Kamerlid' }).click();
	await expect(page.getByText(question.title)).toBeVisible();
	await expect(page.getByText(changedMessage)).toBeVisible();
	await expect(page.getByText(proposalMessage)).not.toBeVisible();
});

test('moderator approving the proposed politician change', async ({ context, page }) => {
  const question = await createQuestion(testAsker, testPoliticianUser, {
    status: 'approved'
  });
  await proposeOtherPolitician(question.id, testModerator.id, { ...testOtherPolitician, ...testOtherPoliticianUser });
  const proposalMessage = `Voor deze vraag aan ${testPoliticianUser.name} (${testFraction.abbreviation}) is een andere politicus voorgesteld en is nog niet openbaar`;
  const changedMessage = `Wacht op antwoord van ${testOtherPoliticianUser.name} (${testOtherFraction.abbreviation})`

  await signInAs(context, testModerator.id);
  await page.goto(`/vragen/${question.slug}?doel=kamerlid_wijzigen`);

  await expect(page.getByRole('heading', { name: 'Vraag & Antwoord' })).toBeVisible();
	await expect(page.getByText(question.title)).toBeVisible();
	await expect(page.getByText(question.body)).toBeVisible();
	await expect(page.getByText(proposalMessage)).toBeVisible();
	await expect(page.getByText(changedMessage)).not.toBeVisible();

  await page.getByRole('button', { name: 'Ja, wijzig het Kamerlid' }).click();
	await expect(page.getByText(question.title)).toBeVisible();
	await expect(page.getByText(changedMessage)).toBeVisible();
	await expect(page.getByText(proposalMessage)).not.toBeVisible();
});
