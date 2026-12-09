import { publish } from '../../../platform/outbox.js';
export const restrict = (): string => publish('access.user.restricted');
