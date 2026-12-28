'use client';
// Building blocks of the staff review queues (P3-10; App Flow §11.1–§11.2; Design Brief W17 "one queue, one detail
// drawer"): a cursor-paged list read, the list + drawer frame, ages and due times, short ids, decision messages and
// the staff-facing texts of the decision errors (backoffice spec §11, §12). Lists carry ids, codes and times only;
// a detail read (logged by the owning module) happens only when staff open an item.
import { Button, cn, EmptyState, StatusBadge } from '@goparcel/ui';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { call, type Failure } from '../auth/call';
import { useProblemText } from '../auth/problem-text';
import { LoadFailed, Loading } from '../data/ui';

interface Page {
  readonly items: readonly unknown[];
  readonly nextCursor: string | null;
}

interface FetchResult<D> {
  readonly data?: D;
  readonly error?: unknown;
  readonly response: Response;
}

export type QueueState<P extends Page> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly failure: Failure }
  | {
      readonly kind: 'ready';
      /** The first page: counts and the head of the queue. */
      readonly head: P;
      readonly items: P['items'];
      readonly nextCursor: string | null;
      /** When the first page arrived (epoch ms): ages are shown against it. */
      readonly loadedAt: number;
      readonly more: 'idle' | 'loading' | 'failed';
    };

/** A queue list read page by page ("Load more"); `reload` reads the first page again, e.g. after a decision. */
export function useQueue<P extends Page>(
  fetchPage: (cursor: string | undefined) => Promise<FetchResult<P>>,
): { state: QueueState<P>; reload: () => void; loadMore: () => void } {
  const [state, setState] = useState<QueueState<P>>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  const fetchRef = useRef(fetchPage);
  useEffect(() => {
    fetchRef.current = fetchPage;
  });

  useEffect(() => {
    let live = true;
    void call(fetchRef.current(undefined)).then((result) => {
      if (!live) return;
      if (!result.ok) {
        setState({ kind: 'error', failure: result });
        return;
      }
      const head = result.data as P;
      setState({
        kind: 'ready',
        head,
        items: head.items,
        nextCursor: head.nextCursor,
        loadedAt: Date.now(),
        more: 'idle',
      });
    });
    return () => {
      live = false;
    };
  }, [round]);

  const reload = useCallback(() => {
    setRound((r) => r + 1);
  }, []);

  const loadMore = useCallback(() => {
    if (state.kind !== 'ready' || state.nextCursor === null || state.more === 'loading') return;
    const cursor = state.nextCursor;
    setState({ ...state, more: 'loading' });
    void call(fetchRef.current(cursor)).then((result) => {
      setState((current) => {
        if (current.kind !== 'ready') return current;
        if (!result.ok) return { ...current, more: 'failed' };
        const page = result.data as P;
        return {
          ...current,
          items: [...current.items, ...page.items],
          nextCursor: page.nextCursor,
          more: 'idle',
        };
      });
    });
  }, [state]);

  return { state, reload, loadMore };
}

/** "3 min", "5 h", "2 d" for a duration in milliseconds. */
export function useAge(): (ms: number) => string {
  const t = useTranslations('review.age');
  return (ms) => {
    const minutes = Math.max(0, Math.floor(ms / 60_000));
    if (minutes < 60) return t('minutes', { n: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return t('hours', { n: hours });
    return t('days', { n: Math.floor(hours / 24) });
  };
}

/** Review due time: "Due in 5 h", or an Overdue badge with how long ago it was due. */
export function DueChip({ due, now, overdue }: { due: string; now: number; overdue: boolean }) {
  const t = useTranslations('review');
  const age = useAge();
  const left = Date.parse(due) - now;
  if (overdue || left <= 0) {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <StatusBadge tone="problem">{t('overdue')}</StatusBadge>
        <span className="text-small text-muted">{t('dueAgo', { age: age(-left) })}</span>
      </span>
    );
  }
  return <span>{t('dueIn', { age: age(left) })}</span>;
}

/** The first block of a UUID, for tables and titles: enough to tell rows apart and to search the audit log. */
export const shortId = (id: string): string => id.slice(0, 8);

export function ShortId({ id }: { id: string }) {
  return (
    <span className="font-mono text-small" title={id}>
      {shortId(id)}
    </span>
  );
}

/** A sensitive value kept hidden on screen until staff ask for it (Design Brief §1 principle 5). */
export function Masked({ value, label }: { value: string; label: string }) {
  const t = useTranslations('review');
  const [shown, setShown] = useState(false);
  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-mono" data-testid={`masked-${label}`}>
        {shown ? value : '•'.repeat(Math.min(value.length, 10))}
      </span>
      <button
        type="button"
        className="text-small font-semibold text-primary underline underline-offset-2"
        aria-label={`${shown ? t('hide') : t('show')} ${label}`}
        onClick={() => {
          setShown((s) => !s);
        }}
      >
        {shown ? t('hide') : t('show')}
      </button>
    </span>
  );
}

/** A short-lived image link (ticket, document): opened in a new tab, as the console CSP loads no other origin. */
export function ImageLink({ href, label }: { href: string; label: string }) {
  const t = useTranslations('review');
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="text-body font-semibold text-primary underline underline-offset-2"
    >
      {t('imageLink', { label })}
    </a>
  );
}

/**
 * The W17 frame: H1 with the queue count, the list on the left and the detail drawer on the right (stacked below
 * 1024 px). `notice` is the outcome of the last decision.
 */
export function QueueFrame({
  title,
  count,
  intro,
  tabs,
  notice,
  list,
  detail,
}: {
  title: string;
  count?: ReactNode;
  intro: string;
  tabs?: ReactNode;
  notice?: ReactNode;
  list: ReactNode;
  detail: ReactNode;
}) {
  return (
    <div className="flex animate-fade-in flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">{title}</h1>
        {count !== undefined && (
          <p className="text-body font-semibold text-dark" data-testid="queue-count">
            {count}
          </p>
        )}
        <p className="max-w-3xl text-body text-muted">{intro}</p>
      </div>
      {tabs}
      <div role="status" className="empty:hidden">
        {notice}
      </div>
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        <div className="min-w-0">{list}</div>
        <div className="min-w-0">{detail}</div>
      </div>
    </div>
  );
}

/** Success message of a decision. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-control bg-success-light px-4 py-3 text-body text-success-text">
      {children}
    </p>
  );
}

/** The list part: loading, failure with "Try again", empty, or the table with "Load more". */
export function QueueList<P extends Page>({
  state,
  reload,
  loadMore,
  children,
}: {
  state: QueueState<P>;
  reload: () => void;
  loadMore: () => void;
  children: (ready: Extract<QueueState<P>, { kind: 'ready' }>) => ReactNode;
}) {
  const t = useTranslations('review');
  const tc = useTranslations('common');
  const problemText = useProblemText();
  if (state.kind === 'loading') return <Loading label={t('loading')} />;
  if (state.kind === 'error') return <LoadFailed failure={state.failure} onRetry={reload} />;
  if (state.items.length === 0) {
    return <EmptyState title={t('emptyTitle')}>{t('emptyBody')}</EmptyState>;
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-card border border-border bg-surface">
        {children(state)}
      </div>
      {state.more === 'failed' && (
        <p role="alert" className="text-body text-danger-text">
          {problemText({ ok: false, problem: undefined, status: 0, retryAfter: undefined })}
        </p>
      )}
      {state.nextCursor !== null && (
        <Button
          variant="outline"
          className="self-start"
          loading={state.more === 'loading'}
          loadingText={tc('pleaseWait')}
          onClick={loadMore}
        >
          {t('loadMore')}
        </Button>
      )}
    </div>
  );
}

/** Table with a caption (visually hidden) and header cells. */
export function QueueTable({
  caption,
  columns,
  children,
}: {
  caption: string;
  columns: readonly string[];
  children: ReactNode;
}) {
  return (
    <table className="w-full min-w-[40rem] border-collapse text-left text-body">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="border-b border-border bg-bg text-small text-muted">
          {columns.map((c) => (
            <th key={c} scope="col" className="px-4 py-2.5 font-semibold">
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

/** One queue row; the first cell holds the link that opens the item in the drawer. */
export function QueueRow({
  selected,
  href,
  label,
  cells,
}: {
  selected: boolean;
  href: string;
  label: ReactNode;
  cells: readonly ReactNode[];
}) {
  return (
    <tr
      className={cn(
        'border-b border-border last:border-0',
        selected ? 'bg-bg shadow-[inset_4px_0_0_var(--color-primary)]' : 'hover:bg-bg',
      )}
    >
      <th scope="row" className="px-4 py-3 font-normal">
        <Link
          href={href}
          scroll={false}
          aria-current={selected ? 'true' : undefined}
          className="font-semibold text-primary underline-offset-2 hover:underline"
        >
          {label}
        </Link>
      </th>
      {cells.map((cell, i) => (
        <td key={i} className="px-4 py-3 align-middle">
          {cell}
        </td>
      ))}
    </tr>
  );
}

/** The detail drawer: a titled panel with a close link; focus moves to its heading when an item opens. */
export function Drawer({
  title,
  closeHref,
  children,
}: {
  title: string;
  closeHref: string;
  children: ReactNode;
}) {
  const t = useTranslations('review');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [title]);
  return (
    <section
      aria-labelledby="review-drawer-title"
      className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4 lg:sticky lg:top-4"
      data-testid="review-drawer"
    >
      <div className="flex items-start justify-between gap-3">
        <h2
          id="review-drawer-title"
          ref={heading}
          tabIndex={-1}
          className="text-h2 break-words focus:outline-none"
        >
          {title}
        </h2>
        <Link
          href={closeHref}
          scroll={false}
          aria-label={t('closeDetail')}
          className="press flex size-11 shrink-0 items-center justify-center rounded-control text-muted hover:bg-bg"
        >
          <X aria-hidden="true" className="size-5" />
        </Link>
      </div>
      <p className="text-small text-muted">{t('auditedRead')}</p>
      {children}
    </section>
  );
}

/** Placeholder of the drawer when no item is open. */
export function DrawerHint() {
  const t = useTranslations('review');
  return (
    <p className="hidden rounded-card border border-dashed border-border px-4 py-8 text-center text-body text-muted lg:block">
      {t('pickItem')}
    </p>
  );
}

/** A titled block inside the drawer. */
export function DrawerSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-4">
      <h3 className="text-h3">{title}</h3>
      {children}
    </div>
  );
}

/**
 * Staff texts for a failed decision (backoffice spec §11 error columns): the publish re-check codes of a ticket
 * approval, the KYC approval refusals (`DUPLICATE_VERIFIED_IDENTITY`, `under_age`, missing identity) and the
 * vehicle name confirmation; everything else as App Flow §9.
 */
export function useReviewProblem(): (failure: Failure) => string {
  const t = useTranslations('review.errors');
  const generic = useProblemText();
  return (failure) => {
    const problem = failure.problem;
    const code = problem?.code;
    const paths = new Map((problem?.errors ?? []).map((e) => [e.path, e.code]));
    if (code === 'STATE_CONFLICT' && problem?.['cause'] === 'DUPLICATE_VERIFIED_IDENTITY') {
      return t('DUPLICATE_VERIFIED_IDENTITY');
    }
    if (code === 'VALIDATION_FAILED') {
      if (paths.get('dob') === 'under_age') return t('UNDER_AGE');
      if (paths.has('nameMatchConfirmed')) return t('NAME_CONFIRM_REQUIRED');
      if (paths.get('legalName') === 'required') return t('LEGAL_NAME_REQUIRED');
      if (paths.get('dob') === 'required') return t('DOB_REQUIRED');
    }
    if (
      code === 'FORBIDDEN' ||
      code === 'STATE_CONFLICT' ||
      code === 'KYC_REQUIRED' ||
      code === 'TRIP_TOO_SOON' ||
      code === 'ACCOUNT_RESTRICTED' ||
      code === 'ACCOUNT_SUSPENDED' ||
      code === 'SERVICE_PAUSED'
    ) {
      return t(code);
    }
    return generic(failure);
  };
}

/** A compact table inside the drawer (attempts, duplicate signals). */
export function SmallTable({
  caption,
  columns,
  rows,
}: {
  caption: string;
  columns: readonly string[];
  rows: readonly (readonly ReactNode[])[];
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-small">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-muted">
            {columns.map((c) => (
              <th key={c} scope="col" className="py-1.5 pr-3 font-semibold">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-border last:border-0">
              {row.map((cell, j) => (
                <td key={j} className="py-1.5 pr-3 align-top">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
