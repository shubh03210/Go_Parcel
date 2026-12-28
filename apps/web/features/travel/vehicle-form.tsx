'use client';
// /travel/vehicles/new (App Flow §2.4, §2.5, §3.3 car-documents gate, §6.1; Design Brief W4; KYC-005, network spec
// §8.2, §8.3). Step 1: the vehicle ⇢ POST /vehicles (SERVICE_PAUSED while new Travel Partner sign-ups are paused;
// TRAVEL_SETUP_REQUIRED before the checklist rules are accepted). Step 2: the driving licence, registration
// certificate and insurance, each ⇢ POST /vehicles/:id/documents → PUT to the signed URL → POST …/complete. Staff
// review them (P3-10a). `?vehicle=<id>` opens step 2 for an existing vehicle; `returnTo` is where "Done" goes.
import { Button, Card, Input, StatusBadge, BackLink } from '@goparcel/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call, codeOf, invalidPaths } from '../auth/call';
import { api, type Schemas } from '../auth/client';
import { withReturnTo } from '../auth/navigation';
import { useMarketProblem } from '../data/problems';
import { putFile, sha256Hex, UPLOAD_MAX_BYTES, uploadTypeOf } from '../data/upload';
import { FormMessage, focusFirstInvalid, focusHeading, PageFrame, Section } from '../data/ui';
import { DOCUMENT_KINDS } from './vehicles';

type Kind = (typeof DOCUMENT_KINDS)[number];
type DocRequest = Schemas['VehicleDocumentUploadRequest'];

export function VehicleForm({
  vehicleId: initialVehicle,
  returnTo,
}: {
  vehicleId: string | undefined;
  returnTo: string | undefined;
}) {
  const t = useTranslations('travel');
  const router = useRouter();
  const [vehicleId, setVehicleId] = useState(initialVehicle);
  const [done, setDone] = useState<ReadonlySet<Kind>>(new Set());
  const finish = returnTo ?? '/travel/vehicles';

  return (
    <PageFrame
      back={
        <BackLink href={returnTo ?? '/travel/vehicles'} as={Link}>
          {t('vehicles.back')}
        </BackLink>
      }
      title={vehicleId === undefined ? t('vehicleForm.title') : t('vehicleForm.documentsTitle')}
      intro={vehicleId === undefined ? t('vehicleForm.intro') : t('vehicleForm.documentsIntro')}
    >
      {vehicleId === undefined ? (
        <VehicleDetails
          returnTo={returnTo}
          onCreated={(id) => {
            setVehicleId(id);
            focusHeading();
          }}
        />
      ) : (
        <>
          {DOCUMENT_KINDS.map((kind) => (
            <DocumentUpload
              key={kind}
              kind={kind}
              vehicleId={vehicleId}
              done={done.has(kind)}
              onDone={() => {
                setDone((d) => new Set([...d, kind]));
              }}
            />
          ))}
          <FormMessage tone="info">{t('vehicleForm.reviewNote')}</FormMessage>
          <Button
            size="lg"
            fullWidth
            variant={done.size === DOCUMENT_KINDS.length ? 'primary' : 'outline'}
            onClick={() => {
              router.push(finish);
            }}
          >
            {done.size === DOCUMENT_KINDS.length ? t('vehicleForm.done') : t('vehicleForm.later')}
          </Button>
        </>
      )}
    </PageFrame>
  );
}

function VehicleDetails({
  returnTo,
  onCreated,
}: {
  returnTo: string | undefined;
  onCreated: (vehicleId: string) => void;
}) {
  const t = useTranslations('travel');
  const tc = useTranslations('common');
  const problemText = useMarketProblem();
  const [registration, setRegistration] = useState('');
  const [makeModel, setMakeModel] = useState('');
  const [colour, setColour] = useState('');
  const [errors, setErrors] = useState<
    Partial<Record<'registration' | 'makeModel' | 'colour', string>>
  >({});
  const [message, setMessage] = useState<string | undefined>();
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    const next: typeof errors = {};
    if (registration.replace(/\s/g, '').length < 6)
      next.registration = t('vehicleForm.errors.registration');
    if (makeModel.trim().length < 2) next.makeModel = t('vehicleForm.errors.text');
    if (colour.trim().length < 2) next.colour = t('vehicleForm.errors.text');
    setErrors(next);
    setMessage(undefined);
    if (Object.keys(next).length > 0) {
      focusFirstInvalid();
      return;
    }
    setBusy(true);
    const result = await call(
      api.POST('/api/v1/vehicles', {
        body: {
          registration: registration.trim(),
          makeModel: makeModel.trim(),
          colour: colour.trim(),
        },
      }),
    );
    setBusy(false);
    if (result.ok) {
      onCreated(result.data.vehicleId);
      return;
    }
    const code = codeOf(result);
    if (code === 'VALIDATION_FAILED' && invalidPaths(result).has('registration')) {
      setErrors({ registration: t('vehicleForm.errors.registration') });
      focusFirstInvalid();
      return;
    }
    if (code === 'STATE_CONFLICT') setMessage(t('vehicleForm.errors.duplicate'));
    else setMessage(problemText(result));
    setSetupNeeded(code === 'TRAVEL_SETUP_REQUIRED');
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="flex flex-col gap-4"
    >
      <Section title={t('vehicleForm.vehicle')}>
        <Input
          label={t('vehicleForm.registration')}
          hint={t('vehicleForm.registrationHint')}
          value={registration}
          autoCapitalize="characters"
          autoComplete="off"
          maxLength={20}
          error={errors.registration}
          onChange={(e) => {
            setRegistration(e.target.value.toUpperCase());
          }}
        />
        <Input
          label={t('vehicleForm.makeModel')}
          value={makeModel}
          maxLength={60}
          error={errors.makeModel}
          onChange={(e) => {
            setMakeModel(e.target.value);
          }}
        />
        <Input
          label={t('vehicleForm.colour')}
          value={colour}
          maxLength={60}
          error={errors.colour}
          onChange={(e) => {
            setColour(e.target.value);
          }}
        />
      </Section>
      <FormMessage>
        {message}
        {setupNeeded && (
          <>
            {' '}
            <Link
              href={withReturnTo('/travel/onboarding', returnTo)}
              className="font-semibold underline"
            >
              {t('vehicleForm.openChecklist')}
            </Link>
          </>
        )}
      </FormMessage>
      <Button type="submit" size="lg" fullWidth loading={busy} loadingText={tc('pleaseWait')}>
        {t('vehicleForm.next')}
      </Button>
    </form>
  );
}

function DocumentUpload({
  kind,
  vehicleId,
  done,
  onDone,
}: {
  kind: Kind;
  vehicleId: string;
  done: boolean;
  onDone: () => void;
}) {
  const t = useTranslations('travel');
  const tc = useTranslations('common');
  const problemText = useMarketProblem();
  const [file, setFile] = useState<File | undefined>();
  const [number, setNumber] = useState('');
  const [name, setName] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [errors, setErrors] = useState<Partial<Record<'file' | 'expiresOn' | 'name', string>>>({});
  const [message, setMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    const next: typeof errors = {};
    const type = file === undefined ? undefined : uploadTypeOf(file);
    if (file === undefined || type === undefined || file.size > UPLOAD_MAX_BYTES)
      next.file = t('documents.errors.file');
    if (kind === 'INSURANCE' && expiresOn === '') next.expiresOn = t('documents.errors.expiresOn');
    if (kind === 'DRIVING_LICENCE' && name.trim().length === 0)
      next.name = t('documents.errors.name');
    setErrors(next);
    setMessage(undefined);
    if (Object.keys(next).length > 0 || file === undefined || type === undefined) {
      focusFirstInvalid();
      return;
    }
    setBusy(true);
    const body: DocRequest = {
      kind,
      contentType: type,
      byteSize: file.size,
      ...(number.trim() === '' ? {} : { number: number.trim() }),
      ...(kind === 'DRIVING_LICENCE' ? { nameOnDocument: name.trim() } : {}),
      ...(expiresOn === '' ? {} : { expiresOn }),
    };
    const created = await call(
      api.POST('/api/v1/vehicles/{id}/documents', { params: { path: { id: vehicleId } }, body }),
    );
    if (!created.ok) {
      setBusy(false);
      if (codeOf(created) === 'VEHICLE_INSURANCE_EXPIRED') {
        setErrors({ expiresOn: problemText(created) });
        focusFirstInvalid();
      } else setMessage(problemText(created));
      return;
    }
    const sha256 = await sha256Hex(file);
    const stored = await putFile(created.data.upload, file);
    if (!stored) {
      setBusy(false);
      setMessage(t('documents.errors.upload'));
      return;
    }
    const completed = await call(
      api.POST('/api/v1/vehicles/{id}/documents/{docId}/complete', {
        params: { path: { id: vehicleId, docId: created.data.documentId } },
        body: { sha256 },
      }),
    );
    setBusy(false);
    if (completed.ok) onDone();
    else setMessage(problemText(completed));
  };

  return (
    <Card>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="flex flex-col gap-4"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-h3">{t(`documents.${kind}`)}</h2>
          {done && <StatusBadge tone="attention">{t('documentStatus.PENDING')}</StatusBadge>}
        </div>
        {done ? (
          <p role="status" className="text-body text-muted">
            {t('documents.sent')}
          </p>
        ) : (
          <>
            {kind === 'DRIVING_LICENCE' && (
              <Input
                label={t('documents.nameOnLicence')}
                hint={t('documents.nameOnLicenceHint')}
                value={name}
                maxLength={100}
                autoComplete="name"
                error={errors.name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            )}
            <Input
              label={t('documents.number')}
              value={number}
              maxLength={100}
              autoComplete="off"
              onChange={(e) => {
                setNumber(e.target.value);
              }}
            />
            {kind === 'INSURANCE' && (
              <Input
                type="date"
                label={t('documents.expiresOn')}
                value={expiresOn}
                error={errors.expiresOn}
                onChange={(e) => {
                  setExpiresOn(e.target.value);
                }}
              />
            )}
            <Input
              type="file"
              label={t('documents.file')}
              hint={t('documents.fileHint')}
              accept="image/jpeg,image/webp,application/pdf"
              error={errors.file}
              className="[&_input]:py-2.5"
              onChange={(e) => {
                setFile(e.target.files?.[0]);
              }}
            />
            <FormMessage>{message}</FormMessage>
            <Button type="submit" variant="secondary" loading={busy} loadingText={tc('pleaseWait')}>
              {t('documents.upload')}
            </Button>
          </>
        )}
      </form>
    </Card>
  );
}
