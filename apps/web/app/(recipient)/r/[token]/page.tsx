// /r/:token (App Flow §7; custody spec §10, §10.7; PD-12). A static shell: nothing about the delivery is rendered on the
// server; the page reads it by `fetch` after the OTP. The title stays the generic site title.
import { RecipientPage } from '../../../../features/recipient/recipient';

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <RecipientPage token={token} />;
}
