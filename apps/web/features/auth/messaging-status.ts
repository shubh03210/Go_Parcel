// Messaging incident for the login status message (PRD R-08, PD-29; platform spec §14.9 `GET /api/v1/meta`
// `messagingIncident`, access spec OP-20). Read on the server when the page renders, so the login page needs
// no extra script; the API caches the flag for up to 30 s. Any failure reads as "no incident".
import { createApiClient } from '@goparcel/api-client';

const LOCAL_API_ORIGIN = 'http://127.0.0.1:3000';

export async function messagingIncidentOpen(): Promise<boolean> {
  const api = createApiClient({
    baseUrl: process.env['API_ORIGIN'] || LOCAL_API_ORIGIN,
    fetch: (request) => fetch(request, { signal: AbortSignal.timeout(2_000) }),
  });
  try {
    const { data } = await api.GET('/api/v1/meta');
    return data?.messagingIncident === true;
  } catch {
    return false;
  }
}
