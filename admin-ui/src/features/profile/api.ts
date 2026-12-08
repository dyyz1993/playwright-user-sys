import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { client } from '@/api/client';
import { toApiError } from '@/api/errors';
import type { paths } from '@/api/schema';
import { CREDIT_HISTORY_LIMIT } from './constants';

type MyStatsResponse = paths['/api/users/me/stats']['get']['responses'][200]['content']['application/json'];
export type MyStats = MyStatsResponse['data'];

type MyCreditsResponse = paths['/api/users/me/credits']['get']['responses'][200]['content']['application/json'];
export type MyCreditItem = MyCreditsResponse['data']['items'][number];

export type UpdateProfilePayload = {
  email: string;
  webhook_url: string;
};

export type ChangePasswordPayload = {
  current_password: string;
  new_password: string;
};

export function useMyStats() {
  return useQuery({
    queryKey: ['profile', 'stats'],
    queryFn: async ({ signal }): Promise<MyStats> => {
      const { data, error, response } = await client.GET('/api/users/me/stats', { signal });
      if (error) throw toApiError(response, error);
      return data.data;
    },
  });
}

export function useMyCreditHistory() {
  return useQuery({
    queryKey: ['profile', 'credits'],
    queryFn: async ({ signal }): Promise<MyCreditItem[]> => {
      const { data, error, response } = await client.GET('/api/users/me/credits', {
        params: { query: { limit: CREDIT_HISTORY_LIMIT } },
        signal,
      });
      if (error) throw toApiError(response, error);
      return data.data.items;
    },
  });
}

export function useRevealMyApiKey() {
  return useMutation({
    mutationFn: async (): Promise<string | null> => {
      const { data, error, response } = await client.GET('/api/users/me/api-key');
      if (error) throw toApiError(response, error);
      return data.data.api_key;
    },
  });
}

export function useUpdateProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: UpdateProfilePayload) => {
      const { error, response } = await client.PUT('/api/users/me', {
        body: payload,
      });
      if (error) throw toApiError(response, error);
      return null;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
  });
}

export function useChangePassword() {
  return useMutation({
    mutationFn: async (payload: ChangePasswordPayload) => {
      const { error, response } = await client.PUT('/api/users/me/password', {
        body: payload,
      });
      if (error) throw toApiError(response, error);
      return null;
    },
  });
}

export function useRegenerateApiKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<string> => {
      const { data, error, response } = await client.POST('/api/users/me/apikey/regenerate');
      if (error) throw toApiError(response, error);
      return data.data.api_key;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
  });
}

export function useTestConnection() {
  return useMutation({
    mutationFn: async (apiKey: string) => {
      const { error, response } = await client.GET('/api/auth/verify', {
        credentials: 'omit',
        headers: { 'x-api-key': apiKey },
      });
      if (error || !response.ok) throw toApiError(response, error);
      return null;
    },
  });
}
