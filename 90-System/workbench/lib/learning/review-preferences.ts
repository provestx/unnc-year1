import { z } from "zod";
import { uuid } from "../stage2-contracts";
export const reviewPreferencesInput = z
  .object({
    operationId: uuid,
    expectedRevision: uuid.nullable(),
    maxItems: z.number().int().min(1).max(50),
    maxMinutes: z.number().int().min(5).max(120),
  })
  .strict();
export const reviewPreferencesSchema = z
  .object({
    revision: uuid.nullable(),
    maxItems: z.number().int().min(1).max(50),
    maxMinutes: z.number().int().min(5).max(120),
  })
  .strict();
export type ReviewPreferences = z.infer<typeof reviewPreferencesSchema>;
export type ReviewPreferencesRequest = z.infer<typeof reviewPreferencesInput>;
export type ReviewPreferenceReceipt = {
  ownerId: string;
  operationId: string;
  requestHash: string;
  preferences: ReviewPreferences & { revision: string };
};
export const defaultReviewPreferences: ReviewPreferences = {
  revision: null,
  maxItems: 10,
  maxMinutes: 25,
};
