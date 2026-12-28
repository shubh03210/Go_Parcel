// /parcels (App Flow §2.4; Design Brief W3; SHIP-*): my parcels.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ParcelList } from '../../../features/parcels/parcel-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('parcels');
  return { title: t('listTitle') };
}

export default function ParcelsPage() {
  return <ParcelList />;
}
