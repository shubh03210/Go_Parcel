'use client';
// `/` sends a signed-in user to /home (App Flow §2.4). The refresh cookie is invisible to the server (it is
// scoped to the refresh path), so the browser decides from the sign-in hint and lets /home's session gate do
// the refresh (and send the user back to /login if the session has ended). No API client here: the landing
// page stays within its JavaScript budget (TD-13).
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Same key as features/auth/client.ts. */
const SIGNED_IN_HINT = 'gp_signed_in';

export function SignedInRedirect() {
  const router = useRouter();
  useEffect(() => {
    try {
      if (localStorage.getItem(SIGNED_IN_HINT) === '1') router.replace('/home');
    } catch {
      // Storage blocked: stay on the landing page.
    }
  }, [router]);
  return null;
}
