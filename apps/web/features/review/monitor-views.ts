// The delivery monitor's views (custody spec §13, contracts `DELIVERY_MONITOR_VIEWS`), readable by the server page.
export const MONITOR_VIEWS = [
  'today',
  'overdue',
  'pending-sync',
  'claims',
  'exceptions',
  'early',
] as const;
export type MonitorView = (typeof MONITOR_VIEWS)[number];
