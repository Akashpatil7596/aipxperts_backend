import { PERMISSIONS, type Permission } from '../common/permissions.js';

/** The roles every new tenant starts with. Tenant admins can edit them afterwards. */
export const DEFAULT_ROLES: Record<string, Permission[]> = {
  Admin: [...PERMISSIONS],
  Editor: [
    'content.create',
    'content.edit',
    'content.delete',
    'content.restore',
    'review.submit',
  ],
  Reviewer: ['review.approve'],
  Publisher: ['publish.publish', 'publish.schedule', 'publish.unpublish'],
};
