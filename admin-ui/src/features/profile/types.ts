import type { z } from 'zod';
import type { changePasswordFormSchema, profileFormSchema } from './schemas';

export type { ChangePasswordPayload, MyCreditItem, MyStats, UpdateProfilePayload } from './api';

export type ProfileFormValues = z.infer<typeof profileFormSchema>;
export type ChangePasswordFormValues = z.infer<typeof changePasswordFormSchema>;

export type QuickStartSnippets = {
  node: string;
  python: string;
  curl: string;
};
