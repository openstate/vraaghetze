import { alias } from 'drizzle-orm/pg-core';
import { schema } from './db';

export const newerAnswer = alias(schema.answer, 'newerAnswer');
export const politicianUser = alias(schema.user, 'politicianUser');
export const pendingAnswer = alias(schema.answer, 'pendingAnswer');
export const newerModerationAction = alias(schema.moderationAction, 'newerModerationAction');
export const moderatorUser = alias(schema.user, 'moderatorUser');
