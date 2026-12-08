import createClient from 'openapi-fetch';
import type { paths } from './schema';

export const client = createClient<paths>({
  credentials: 'same-origin',
  headers: { Accept: 'application/json' },
});
