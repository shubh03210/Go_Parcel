// /travel/vehicles/new (App Flow §2.4, §3.3; Design Brief W4; KYC-005): add a vehicle and its documents.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { safeReturnTo } from '../../../../../features/auth/navigation';
import { UUID } from '../../../../../features/kyc/resume';
import { VehicleForm } from '../../../../../features/travel/vehicle-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('travel');
  return { title: t('vehicleForm.title') };
}

type Param = string | string[] | undefined;
const one = (value: Param): string | undefined => (typeof value === 'string' ? value : undefined);

interface Props {
  searchParams: Promise<{ returnTo?: Param; vehicle?: Param }>;
}

export default async function NewVehiclePage({ searchParams }: Props) {
  const params = await searchParams;
  const vehicle = one(params.vehicle);
  return (
    <VehicleForm
      vehicleId={vehicle !== undefined && UUID.test(vehicle) ? vehicle : undefined}
      returnTo={safeReturnTo(one(params.returnTo))}
    />
  );
}
