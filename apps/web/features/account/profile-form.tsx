'use client';
// Profile forms (USER-001, USER-002; access spec §7.1, §7.2; Design Brief W1/W4):
// - `ProfileSetup` — /onboarding/profile (App Flow §3.1): first name*, language*, WhatsApp updates*, email,
//   emergency contact → ⇢ PATCH /me + ⇢ PATCH /me/preferences → `returnTo` or /home.
// - `ProfileSettings` — /settings: name (read-only once KYC verified the legal name), email, emergency contact
//   → **Save** ⇢ PATCH /me ⟳.
import { Banner, Button, Card, Input } from '@goparcel/ui';
import { CircleCheck } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { type SyntheticEvent, type ReactNode, useState } from 'react';
import { call, codeOf, invalidPaths } from '../auth/call';
import { api, type Me, type Schemas } from '../auth/client';
import { isIndianMobile, nationalDigits, toE164 } from '../auth/phone';
import { PhoneInput } from '../auth/phone-input';
import { useProblemText } from '../auth/problem-text';
import { setLocaleCookie } from './locale';
import { useSession } from './session';

type MeUpdate = Schemas['MeUpdateRequest'];

interface Fields {
  name: string;
  email: string;
  contactName: string;
  contactPhone: string;
}

type FieldErrors = Partial<Record<keyof Fields | 'form', string>>;

const NAME_MIN = 2;
const NAME_MAX = 40;
const CONTACT_NAME_MAX = 80;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fieldsOf(me: Me): Fields {
  const contact = me.profile.emergencyContact;
  return {
    name: me.profile.displayFirstName ?? '',
    email: me.profile.email ?? '',
    contactName: contact?.name ?? '',
    contactPhone: contact === null ? '' : nationalDigits(contact.phone),
  };
}

/** Inline checks, the same limits as the server (contracts DISPLAY_FIRST_NAME_LENGTH, …). */
function useValidate() {
  const t = useTranslations('settings');
  return (fields: Fields, nameEditable: boolean): FieldErrors => {
    const errors: FieldErrors = {};
    const name = Array.from(fields.name.trim()).length;
    if (nameEditable && (name < NAME_MIN || name > NAME_MAX)) errors.name = t('errors.name');
    const email = fields.email.trim();
    if (email !== '' && (!EMAIL.test(email) || email.length > 254))
      errors.email = t('errors.email');
    const hasName = fields.contactName.trim() !== '';
    const hasPhone = fields.contactPhone.trim() !== '';
    if (hasName !== hasPhone) {
      if (!hasName) errors.contactName = t('errors.contactBoth');
      else errors.contactPhone = t('errors.contactBoth');
    } else if (hasName) {
      const length = Array.from(fields.contactName.trim()).length;
      if (length < NAME_MIN || length > CONTACT_NAME_MAX)
        errors.contactName = t('errors.contactName');
      if (!isIndianMobile(nationalDigits(fields.contactPhone)))
        errors.contactPhone = t('errors.phone');
    }
    return errors;
  };
}

/** The PATCH /me body for what changed (only the fields sent change, access spec §7.1). */
function changes(me: Me, fields: Fields, nameEditable: boolean): MeUpdate {
  const before = fieldsOf(me);
  const body: MeUpdate = {};
  if (nameEditable && fields.name.trim() !== before.name)
    body.displayFirstName = fields.name.trim();
  const email = fields.email.trim();
  if (email !== before.email) body.email = email === '' ? null : email;
  const contactName = fields.contactName.trim();
  const contactDigits = nationalDigits(fields.contactPhone);
  if (contactName !== before.contactName || contactDigits !== before.contactPhone) {
    body.emergencyContact =
      contactName === '' ? null : { name: contactName, phone: toE164(contactDigits) };
  }
  return body;
}

function useServerErrors() {
  const t = useTranslations('settings');
  const problemText = useProblemText();
  return (failure: Parameters<typeof problemText>[0]): FieldErrors => {
    if (codeOf(failure) !== 'VALIDATION_FAILED') return { form: problemText(failure) };
    const paths = invalidPaths(failure);
    const errors: FieldErrors = {};
    if (paths.has('displayFirstName')) errors.name = t('errors.name');
    if (paths.has('email')) errors.email = t('errors.email');
    if ([...paths].some((p) => p.startsWith('emergencyContact'))) {
      errors.contactPhone = t('errors.phone');
    }
    if (Object.keys(errors).length === 0) errors.form = problemText(failure);
    return errors;
  };
}

function ProfileFields({
  fields,
  set,
  errors,
  nameEditable,
  extra,
}: {
  fields: Fields;
  set: (patch: Partial<Fields>) => void;
  errors: FieldErrors;
  nameEditable: boolean;
  extra?: ReactNode;
}) {
  const t = useTranslations('settings');
  return (
    <>
      <Card className="flex flex-col gap-4">
        <Input
          label={t('firstName')}
          name="firstName"
          autoComplete="given-name"
          value={fields.name}
          readOnly={!nameEditable}
          hint={nameEditable ? t('firstNameHint') : t('nameFromKyc')}
          error={errors.name}
          onChange={(e) => {
            set({ name: e.target.value });
          }}
        />
        {extra}
        <Input
          label={t('email')}
          name="email"
          type="email"
          autoComplete="email"
          value={fields.email}
          hint={t('emailHint')}
          error={errors.email}
          onChange={(e) => {
            set({ email: e.target.value });
          }}
        />
      </Card>
      <Card className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-h3">{t('emergencyContact')}</h2>
          <p className="text-small text-muted">{t('emergencyContactHint')}</p>
        </div>
        <Input
          label={t('contactName')}
          name="contactName"
          autoComplete="off"
          value={fields.contactName}
          error={errors.contactName}
          onChange={(e) => {
            set({ contactName: e.target.value });
          }}
        />
        <PhoneInput
          name="contactPhone"
          label={t('contactPhone')}
          value={fields.contactPhone}
          error={errors.contactPhone}
          onChange={(v) => {
            set({ contactPhone: v });
          }}
        />
      </Card>
    </>
  );
}

function Choice({
  legend,
  name,
  value,
  options,
  onChange,
  error,
}: {
  legend: string;
  name: string;
  value: string | undefined;
  options: readonly { value: string; label: string; lang?: string }[];
  onChange: (value: string) => void;
  error?: string | undefined;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-body font-semibold text-dark">{legend}</legend>
      <div className="grid grid-cols-2 gap-2">
        {options.map((o) => (
          <label
            key={o.value}
            lang={o.lang}
            className={`flex min-h-12 cursor-pointer items-center gap-2 rounded-control border px-4 text-body font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/30 ${
              value === o.value
                ? 'border-primary bg-primary-light text-primary'
                : 'border-border bg-surface'
            }`}
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={value === o.value}
              onChange={() => {
                onChange(o.value);
              }}
              className="size-4 accent-primary"
            />
            {o.label}
          </label>
        ))}
      </div>
      <p aria-live="polite" className="text-small text-danger empty:hidden">
        {error}
      </p>
    </fieldset>
  );
}

export function ProfileSetup({ returnTo }: { returnTo: string | undefined }) {
  const t = useTranslations('settings');
  const tc = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const validate = useValidate();
  const serverErrors = useServerErrors();
  const { me, setMe } = useSession();
  const [fields, setFields] = useState(() => fieldsOf(me));
  const [language, setLanguage] = useState<'en' | 'hi'>(locale === 'hi' ? 'hi' : 'en');
  const [whatsapp, setWhatsapp] = useState<'yes' | 'no' | undefined>();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const nameEditable = !me.profile.nameFromKyc;

  const submit = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault();
    const next = validate(fields, nameEditable);
    if (whatsapp === undefined) next.form = t('errors.whatsappChoice');
    if (nameEditable && fields.name.trim() === '') next.name = t('errors.name');
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setBusy(true);
    const body = changes(me, fields, nameEditable);
    const profile =
      Object.keys(body).length === 0
        ? ({ ok: true, data: me, status: 200 } as const)
        : await call(api.PATCH('/api/v1/me', { body }));
    if (!profile.ok) {
      setBusy(false);
      setErrors(serverErrors(profile));
      return;
    }
    const prefs = await call(
      api.PATCH('/api/v1/me/preferences', {
        body: { language, whatsappOptIn: whatsapp === 'yes' },
      }),
    );
    if (!prefs.ok) {
      setBusy(false);
      setMe(profile.data);
      setErrors(serverErrors(prefs));
      return;
    }
    setMe({ ...profile.data, preferences: prefs.data });
    if (language !== locale) setLocaleCookie(language);
    router.replace(returnTo ?? '/home');
    if (language !== locale) router.refresh();
  };

  return (
    <form
      noValidate
      className="flex animate-fade-in flex-col gap-5"
      onSubmit={(e) => void submit(e)}
    >
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">{t('setupTitle')}</h1>
        <p className="text-body text-muted">{t('setupIntro')}</p>
      </div>
      <ProfileFields
        fields={fields}
        set={(patch) => {
          setFields({ ...fields, ...patch });
        }}
        errors={errors}
        nameEditable={nameEditable}
        extra={
          <>
            <Choice
              legend={t('language')}
              name="language"
              value={language}
              options={[
                { value: 'en', label: 'English', lang: 'en' },
                { value: 'hi', label: 'हिन्दी', lang: 'hi' },
              ]}
              onChange={(v) => {
                setLanguage(v === 'hi' ? 'hi' : 'en');
              }}
            />
            <Choice
              legend={t('whatsappQuestion')}
              name="whatsapp"
              value={whatsapp}
              options={[
                { value: 'yes', label: t('yes') },
                { value: 'no', label: t('no') },
              ]}
              onChange={(v) => {
                setWhatsapp(v === 'yes' ? 'yes' : 'no');
              }}
              error={errors.form === t('errors.whatsappChoice') ? errors.form : undefined}
            />
            <p className="-mt-2 text-small text-muted">{t('whatsappHint')}</p>
          </>
        }
      />
      {errors.form !== undefined && errors.form !== t('errors.whatsappChoice') && (
        <Banner tone="error" live>
          {errors.form}
        </Banner>
      )}
      <Button type="submit" size="lg" fullWidth loading={busy} loadingText={tc('pleaseWait')}>
        {t('continue')}
      </Button>
    </form>
  );
}

export function ProfileSettings() {
  const t = useTranslations('settings');
  const tc = useTranslations('common');
  const validate = useValidate();
  const serverErrors = useServerErrors();
  const { me, setMe } = useSession();
  const [fields, setFields] = useState(() => fieldsOf(me));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const nameEditable = !me.profile.nameFromKyc;

  const submit = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault();
    setSaved(false);
    const next = validate(fields, nameEditable);
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const body = changes(me, fields, nameEditable);
    if (Object.keys(body).length === 0) {
      setSaved(true);
      return;
    }
    setBusy(true);
    const result = await call(api.PATCH('/api/v1/me', { body }));
    setBusy(false);
    if (!result.ok) {
      setErrors(serverErrors(result));
      return;
    }
    setMe(result.data);
    setFields(fieldsOf(result.data));
    setSaved(true);
  };

  return (
    <form noValidate className="flex flex-col gap-5" onSubmit={(e) => void submit(e)}>
      <ProfileFields
        fields={fields}
        set={(patch) => {
          setSaved(false);
          setFields({ ...fields, ...patch });
        }}
        errors={errors}
        nameEditable={nameEditable}
      />
      {errors.form !== undefined && (
        <Banner tone="error" live>
          {errors.form}
        </Banner>
      )}
      <div role="status">
        {saved && (
          <Banner tone="success" icon={<CircleCheck />}>
            {t('saved')}
          </Banner>
        )}
      </div>
      <Button type="submit" size="lg" fullWidth loading={busy} loadingText={tc('pleaseWait')}>
        {t('save')}
      </Button>
    </form>
  );
}
