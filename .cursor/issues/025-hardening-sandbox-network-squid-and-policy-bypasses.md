# 025 — ปิดช่องโหว่ Sandbox Network, Squid Egress, Symlink Traversal และ Policy Bypass

**ขนาด:** M–L (แบ่ง 1–2 sessions; **ต้องขออนุมัติผู้ใช้ก่อนแตะ Security Sandbox / Docker Compose**)
**สถานะ:** เปิด — **P0 Security (ต้องขออนุมัติก่อนแก้ Sandbox Policy)**

## ปัญหา
1. **Job Container อยู่บนเครือข่าย `scanner_internal` ร่วมกับ `docker-proxy:2375`, `redis`, `postgres`, `api`** (`docker-compose.yml:118,260`, `apps/worker/src/runner.ts:215`) — สคริปต์ใน job แค่ `unset HTTP_PROXY` แล้วยิง `docker-proxy:2375` สร้าง privileged container หลุดออกจาก sandbox ได้ทันที
2. **Squid `allowed_domains` ขาดแฟล็ก `-n`** (`infra/egress-proxy/squid.conf:35`) — บายพาส Egress Allowlist ผ่าน Reverse DNS (PTR) ได้
3. **Symlink Traversal ใน `.gitlab-ci.yml` และ `include: local`** (`apps/worker/src/index.ts:312-332,470-485`) — ไม่ใช้ `realpathSync` ตรวจปลายทาง symlink ทำให้ repo ชี้ไปอ่านไฟล์ใน worker container (เช่น `/proc/self/environ`) ได้
4. **Security Policy Bypass** (`packages/pipeline-core/src/policy.ts`, `ignore-paths.ts`):
   - ไม่ตรวจ global `pipeline.variables` และ `image.entrypoint`
   - `imageAllowlist` wildcard `*` หลัง `:` จับคู่ `/` ข้าม registry ได้ (เช่น `alpine:*` แมตช์ `alpine:5000/attacker/evil`)
   - `ignore-paths` ยอมรับ `**/*`, `?*`, `/./.git`, `./!secret` ทำให้ข้ามทั้ง repo (0 findings) หรือหลุดการบล็อก `.git`

## เป้าหมาย
- แยกเครือข่าย `scanner_jobs` (`internal: true`) ให้มีเฉพาะ job container กับ `egress-proxy` เท่านั้น (ไม่เชื่อมกับ `docker-proxy`, `postgres`, `redis`, `api`)
- ปิดช่องโหว่ Squid `-n`, Symlink Traversal และ Policy / `ignore-paths` bypass พร้อม unit tests แบบ TDD

## เกณฑ์ยอมรับ (Acceptance)
- [ ] ได้รับอนุมัติจากผู้ใช้ก่อนแก้ `docker-compose.yml` และ `infra/egress-proxy/squid.conf`
- [ ] แยกเครือข่าย `scanner_jobs` และทดสอบจาก job container ว่าติดต่อ `docker-proxy:2375` / `redis:6379` / `postgres:5432` ไม่ได้ แต่ยังผ่าน `egress-proxy:3128` ได้
- [ ] เพิ่ม `-n` ใน `acl allowed_domains dstdomain -n` ของ `squid.conf`
- [ ] ใช้ `realpathSync` ตรวจ `.gitlab-ci.yml` และ `createSafeLocalFileResolver` ใน `apps/worker/src/index.ts`
- [ ] เขียน TDD tests และอุด bypass ใน `packages/pipeline-core/src/policy.ts` และ `ignore-paths.ts`
- [ ] `npm test`, `npm run typecheck` ผ่าน + rebuild Docker + อัปเดต `apps/web/content/USER_GUIDE.md` หากมีผลต่อผู้ใช้
