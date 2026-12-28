'use client';
// /trips/:id/ticket (App Flow §6.3 "Ticket rejected → Upload new ticket"; Design Brief W4; TRIP-002): the reason of
// the last check and a new upload; afterwards back to the trip.
import { BackLink } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '../auth/client';
import { useApi } from '../data/use-api';
import { LoadFailed, Loading, PageFrame, Section } from '../data/ui';
import { TicketState, TicketUpload } from './ticket-upload';

export function TicketPage({ tripId }: { tripId: string }) {
  const t = useTranslations('trips');
  const tl = useTranslations('loading');
  const router = useRouter();
  const { state, reload } = useApi(
    () => api.GET('/api/v1/trips/{id}', { params: { path: { id: tripId } } }),
    [tripId],
  );
  return (
    <PageFrame
      back={
        <BackLink href={`/trips/${tripId}`} as={Link}>
          {t('backToTrip')}
        </BackLink>
      }
      title={t('ticket.pageTitle')}
      intro={t('ticket.pageIntro')}
    >
      {state.kind === 'loading' && <Loading label={tl('label')} rows={1} />}
      {state.kind === 'error' && <LoadFailed failure={state.failure} onRetry={reload} />}
      {state.kind === 'ready' && (
        <Section title={t('ticket.title')}>
          <div className="flex items-center justify-between gap-3">
            <span className="text-body">{t('ticket.current')}</span>
            <TicketState ticket={state.data.ticket} />
          </div>
          {state.data.mode === 'CAR' ? (
            <p className="text-body text-muted">{t('ticket.notForCar')}</p>
          ) : (
            <TicketUpload
              tripId={tripId}
              onUploaded={() => {
                router.push(`/trips/${tripId}`);
              }}
            />
          )}
        </Section>
      )}
    </PageFrame>
  );
}
