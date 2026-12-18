/**
 * Every permission a tenant role can hold. Roles store these strings; the
 * PermissionsGuard compares them against @RequirePermissions() on a route.
 */
export const PERMISSIONS = [
  'content.create',
  'content.edit',
  'content.delete',
  'content.restore',
  'review.submit',
  'review.approve',
  'publish.publish',
  'publish.schedule',
  'publish.unpublish',
  'users.manage',
  'audit.view',
] as const;

export type Permission = (typeof PERMISSIONS)[number];
