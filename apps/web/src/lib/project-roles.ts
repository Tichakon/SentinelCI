import type { ProjectRole } from './api';

export const PROJECT_ROLES: Array<{ value: ProjectRole; label: string; hint: string }> = [
  { value: 'viewer', label: 'ผู้ชม', hint: 'ดูผลและดาวน์โหลดรายงาน' },
  { value: 'editor', label: 'ผู้แก้ไข', hint: 'สั่งสแกนและแก้การตั้งค่า' },
  { value: 'owner', label: 'เจ้าของ', hint: 'จัดการสมาชิก เปลี่ยน URL และลบโปรเจกต์' },
];

export const roleLabel = (role: ProjectRole) =>
  PROJECT_ROLES.find((r) => r.value === role)?.label ?? role;

export const canScan = (role: ProjectRole) => role !== 'viewer';

/** Name to show for a project's default credential; it may belong to another member. */
export function defaultCredentialLabel(project: {
  defaultCredentialId: string | null;
  defaultCredentialName?: string | null;
}): string {
  if (!project.defaultCredentialId) return 'ไม่ใช้ (Public)';
  return project.defaultCredentialName ?? 'ของสมาชิกคนอื่น';
}
