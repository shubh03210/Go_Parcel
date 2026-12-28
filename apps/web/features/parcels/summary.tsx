'use client';
// The facts of a parcel (W7 route card and facts), shared by the declaration and the parcel page.
import { useLocale, useTranslations } from 'next-intl';
import type { Schemas } from '../auth/client';
import { useFormat } from '../data/format';
import { localName, type MasterData } from '../data/master-data';
import { Facts, Section } from '../data/ui';

type Shipment = Schemas['Shipment'];

export function ParcelFacts({
  shipment,
  master,
  categories,
}: {
  shipment: Shipment;
  master: MasterData;
  categories: Schemas['ShipmentCategories'] | undefined;
}) {
  const t = useTranslations('parcels');
  const locale = useLocale();
  const f = useFormat();
  const none = t('summary.notSet');
  const category = categories?.items.find((c) => c.id === shipment.categoryId);
  const r = shipment.recipient;
  return (
    <>
      <Section title={t('form.route')}>
        <p className="text-h3">
          {t('routeName', {
            from: localName(master.city(shipment.originCityId), locale) ?? none,
            to: localName(master.city(shipment.destinationCityId), locale) ?? none,
          })}
        </p>
        <Facts
          rows={[
            [
              t('form.window'),
              shipment.windowStart !== null && shipment.windowEnd !== null
                ? t('summary.window', {
                    start: f.dateTime(shipment.windowStart),
                    end: f.dateTime(shipment.windowEnd),
                  })
                : none,
            ],
          ]}
        />
      </Section>
      <Section title={t('form.parcel')}>
        <Facts
          rows={[
            [t('form.size'), shipment.sizeClass === null ? none : t(`size.${shipment.sizeClass}`)],
            [t('summary.weight'), shipment.weightG === null ? none : f.kg(shipment.weightG)],
            [
              t('form.category'),
              category === undefined ? none : (localName(category, locale) ?? none),
            ],
            [t('summary.contents'), shipment.description ?? none],
            [
              t('summary.value'),
              shipment.declaredValuePaise === null ? none : f.money(shipment.declaredValuePaise),
            ],
            [t('form.fragile'), shipment.fragile ? t('summary.yes') : t('summary.no')],
          ]}
        />
      </Section>
      <Section title={t('form.recipient')}>
        <Facts
          rows={
            r.isSender
              ? [[t('summary.recipient'), t('summary.toSelf')]]
              : [
                  [t('form.recipientName'), r.name ?? none],
                  [t('summary.phone'), r.phone ?? none],
                ]
          }
        />
      </Section>
      <Section title={t('form.payment')}>
        <Facts
          rows={[
            [
              t('form.paymentLegend'),
              shipment.paymentMethod === null ? none : t(`payment.${shipment.paymentMethod}`),
            ],
          ]}
        />
      </Section>
    </>
  );
}
