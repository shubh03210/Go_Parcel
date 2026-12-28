// /parcels/:id/declaration (App Flow §5.1; Design Brief W4; SHIP-002, SHIP-003): declaration, sign and publish.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { UUID } from '../../../../../features/kyc/resume';
import { Declaration } from '../../../../../features/parcels/declaration';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('parcels');
  return { title: t('declaration.title') };
}

export default async function DeclarationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <Declaration shipmentId={id} />;
}
