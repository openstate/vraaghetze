import { expect, signInAs, test } from './fixtures';
import { testAsker, testModerator, testPolitician, testPoliticianUser } from './data';
import { createQuestion, getEnqueuedMail, e2eTestBeforeEach, createAnswer, getLastModerationActionForQuestion } from './test-utils';
import { todo } from 'node:test';

test.beforeEach(async ({ page }) => {
	await e2eTestBeforeEach(page);
});

test('a moderator can propose a different politician before approval', async ({
	context,
	page
}) => {
	const title = 'Wat doet u tegen de wooncrisis?';
	const body = 'In mijn gemeente staan mensen jaren op de wachtlijst voor een sociale huurwoning.';
	const question = await createQuestion(testAsker, testPoliticianUser, { title, body });

	await signInAs(context, testModerator.id);

	await page.goto('/modereren/vragen');
	await expect(page.getByRole('heading', { name: 'Moderatie' })).toBeVisible();
	await expect(page.getByText(title)).toBeVisible();
	await expect(page.getByText(body)).toBeVisible();
	await page.getByRole('button', { name: 'Kamerlid aanpassen' }).click();

	await expect(page.getByText('Selecteer ander Kamerlid')).toBeVisible();
	await page.getByLabel('Naam').fill(testPoliticianUser.name);
	await page.getByRole('link', { name: testPoliticianUser.name }).last().click();

	await expect(
		page.getByText(`Bevestig het aanpassen van het Kamerlid naar ${testPolitician.slug}`)
	).toBeVisible();
	await page.getByRole('button', { name: 'Kamerlid aanpassen' }).last().click();

	await expect(page.getByText('pending-wrong-politician')).toBeVisible();
	await expect(page.getByText(`naar ${testPolitician.slug}`)).toBeVisible();
	const sentEmail = await getEnqueuedMail(testAsker.email);
	expect(sentEmail.subject).toEqual('Voorgestelde wijziging Kamerlid voor jouw vraag');
	expect(sentEmail.to).toEqual(testAsker.email);
	expect(sentEmail.body).toContain(
		`http://127.0.0.1:4173/vragen/${question.slug}?doel=kamerlid_wijzigen`
	);
});

test('a moderator can make a single redaction in the list', async ({ context, page }) => {
	const telephoneNumber = '06 12345678';
	const replaceText = '<verwijderd>';
	const questionBody = `This question contains the private telephone number ${telephoneNumber} to be redacted.`;
	const redactedBody = `This question contains the private telephone number ${replaceText} to be redacted.`;
	const question = await createQuestion(testAsker, testPoliticianUser, { body: questionBody });

	await signInAs(context, testModerator.id);
	await page.goto('/modereren/vragen');

	await expect(page.getByRole('heading', { name: 'Moderatie' })).toBeVisible();
	await expect(page.getByText(questionBody)).toBeVisible();
	await expect(page.getByText(redactedBody)).not.toBeVisible();
	await page.getByRole('button', { name: 'Redigeren' }).click();

	await expect(page.getByText('Originele tekst')).toBeVisible();
	await expect(page.getByText('Nieuwe tekst')).toBeVisible();
	await page.getByLabel('Te vervangen tekst').fill(telephoneNumber);
	await page.getByRole('button', { name: 'Preview' }).click();

	await expect(page.getByText(redactedBody)).toBeVisible();
	await expect(page.getByText(questionBody)).toBeVisible();
	await page.getByRole('button', { name: 'Opslaan' }).click();

	await expect(page.getByText('De vraag is geredigeerd.')).toBeVisible();
	await expect(page.getByText('Originele tekst')).not.toBeVisible();
	await expect(page.getByText('Nieuwe tekst')).not.toBeVisible();
	await expect(page.getByText(redactedBody)).toBeVisible();
	await expect(page.getByText(questionBody)).not.toBeVisible();
	await expect(page.getByText(`"${telephoneNumber}" → "${replaceText}"`)).toBeVisible();

	const moderationAction = await getLastModerationActionForQuestion(question.id);
	expect(moderationAction.action).toBe('question-redacted');
	expect(moderationAction.meta).toMatchObject({
		searchTexts: [telephoneNumber],
		replaceTexts: [replaceText],
		original: questionBody,
		redacted: redactedBody
	});
});

test('a moderator can make multiple redactions in the list', async ({ context, page }) => {
	const telephoneNumber = '06 12345678';
	const replaceText1 = '<verwijderd>';
	const address = 'Dorpsstraat 1';
	const replaceText2 = '<verborgen>';
	const questionBody = `This answer contains the private telephone number ${telephoneNumber} and the ${address} to be redacted.`;
	const redactedBody1 = `This answer contains the private telephone number ${replaceText1} and the ${address} to be redacted.`;
	const redactedBody = `This answer contains the private telephone number ${replaceText1} and the ${replaceText2} to be redacted.`;
	const question = await createQuestion(testAsker, testPoliticianUser, { body: questionBody });

	await signInAs(context, testModerator.id);
	await page.goto('/modereren/vragen');

	await expect(page.getByRole('heading', { name: 'Moderatie' })).toBeVisible();
	await expect(page.getByText(questionBody)).toBeVisible();
	await expect(page.getByText(redactedBody)).not.toBeVisible();
	await page.getByRole('button', { name: 'Redigeren' }).click();

	await expect(page.getByText('Originele tekst')).toBeVisible();
	await expect(page.getByText('Nieuwe tekst')).toBeVisible();
	await page.getByLabel('Te vervangen tekst').fill(telephoneNumber);
	await page.getByTitle('Regel toevoegen').click();

	await expect(page.getByText(redactedBody1)).toBeVisible();
	await expect(page.getByText(questionBody)).toBeVisible();
	await page.getByLabel('Te vervangen tekst').last().fill(address);
	await page.getByLabel('Vervangen door').last().fill(replaceText2);
	await page.getByRole('button', { name: 'Preview' }).click();

	await expect(page.getByText(redactedBody)).toBeVisible();
	await expect(page.getByText(questionBody)).toBeVisible();
	await page.getByRole('button', { name: 'Opslaan' }).click();

	await expect(page.getByText('De vraag is geredigeerd.')).toBeVisible();
	await expect(page.getByText('Originele tekst')).not.toBeVisible();
	await expect(page.getByText('Nieuwe tekst')).not.toBeVisible();
	await expect(page.getByText(redactedBody)).toBeVisible();
	await expect(page.getByText(questionBody)).not.toBeVisible();
	await expect(page.getByText(`"${telephoneNumber}" → "${replaceText1}"`)).toBeVisible();
	await expect(page.getByText(`"${address}" → "${replaceText2}"`)).toBeVisible();

	const moderationAction = await getLastModerationActionForQuestion(question.id);
	expect(moderationAction.action).toBe('question-redacted');
	expect(moderationAction.meta).toMatchObject({
		searchTexts: [telephoneNumber, address],
		replaceTexts: [replaceText1, replaceText2],
		original: questionBody,
		redacted: redactedBody
	});
});
