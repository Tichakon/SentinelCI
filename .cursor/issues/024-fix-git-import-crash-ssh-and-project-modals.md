# 024 — แก้บั๊กพังด่วน: GitImportModal แครช, ฟีเจอร์ `git_ssh` และ ProjectFormModal

**ขนาด:** S (เสร็จภายใน session เดียว + ตรวจใน browser จริง desktop & 375px)
**สถานะ:** เปิด — **P0 เร่งด่วน**

## ปัญหา
1. **หน้า `/projects` แครชทันทีเมื่อกดปุ่ม "Import from Git"** (`apps/web/src/components/GitImportModal.tsx:72,103-117`) — มี `if (!open) return null;` ก่อนเรียก `useMemo` 2 ตัว ละเมิด Rules of Hooks ของ React
2. **ฟีเจอร์ `git_ssh` พังทั้งหมดทั้ง API และ Worker** (`infra/docker/api.Dockerfile:3`, `infra/docker/worker.Dockerfile:3`) — ติดตั้งเฉพาะ `git` ไม่มี `openssh-client` ทำให้ทดสอบ SSH / ดึง branch / sync template / clone ผ่าน `ssh://` ล้มเหลวทุกครั้ง (`cannot run ssh: No such file or directory`)
3. **หน้า `/projects/[id]` กด "แก้ไข" ไม่เห็นและแก้ Group ไม่ได้** (`apps/web/src/app/projects/[id]/page.tsx:54-62,265-272`) — ไม่ได้เรียก `api.listProjectGroups()` และไม่ส่ง prop `groups` เข้า `ProjectFormModal`
4. **`ProjectFormModal` ไม่มี scroll** (`apps/web/src/components/ProjectFormModal.tsx:106-121`) — บนมือถือ (~375px) หรือจอเตี้ย ปุ่มปิดและปุ่มบันทึกหลุดขอบจอกดไม่ได้
5. **ลิงก์ `/credentials` ใน `GitImportModal.tsx:275-280` เป็นลิงก์ตาย 404** — ควรชี้ไป `/settings`

## เป้าหมาย
- กด **Import from Git** บน `/projects` เปิดใช้งานได้ปกติไม่แครช และลิงก์ไป Credentials Vault ใช้งานได้
- Container `api` และ `worker` มี `openssh-client` พร้อมใช้งาน `git_ssh`
- หน้า `/projects/[id]` แก้ไข Project Group ได้ และ `ProjectFormModal` สโครลได้บนจอ ~375px

## เกณฑ์ยอมรับ (Acceptance)
- [ ] ย้าย `useMemo` ใน `GitImportModal.tsx` ขึ้นก่อน `if (!open) return null;` และแก้ลิงก์ `/credentials` → `/settings`
- [ ] เพิ่ม `openssh-client` ใน `infra/docker/api.Dockerfile` และ `infra/docker/worker.Dockerfile` และตรวจ `which ssh` ใน container จริง
- [ ] โหลดและส่ง `groups` ให้ `ProjectFormModal` ใน `apps/web/src/app/projects/[id]/page.tsx`
- [ ] เพิ่ม `max-h` + `overflow-y-auto` ให้ `ProjectFormModal.tsx`
- [ ] `npm test` และ `npm run typecheck` ผ่าน 0 errors
- [ ] Rebuild Docker (`api`, `worker`, `web`) และตรวจใน browser จริงทั้ง desktop และ ~375px
