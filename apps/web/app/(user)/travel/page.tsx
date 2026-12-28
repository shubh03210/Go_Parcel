// /travel → the Travel Partner checklist (App Flow §6.1).
import { redirect } from 'next/navigation';

export default function TravelPage() {
  redirect('/travel/onboarding');
}
