# 026 — ปิดช่องโหว่ IDOR / สิทธิ์ข้ามผู้ใช้ และ SSRF ฝั่ง API

**ขนาด:** M (1–2 sessions)
**สถานะ:** เสร็จแล้ว — **P0 Security**

## ปัญหา
1. **IDOR + Secret Exfiltration บน Credentials** (`apps/api/src/routes/credentials.ts`, `git.ts`, `scans.ts`, `projects.ts`, `templates.ts`) — ไม่มีเช็ก `createdBy` หรือสิทธิ์ `admin` ทำให้ผู้ใช้ `member` ดู/แก้/ลบ Credential ของผู้ใช้คนอื่นได้ และส่ง `testUrl`/`baseUrl` ที่ควบคุมเพื่อดึง plaintext PAT/API token ออกไปได้
2. **Unrestricted SSRF** — `POST /api/credentials/test` สาขา `scanner_secret` (`credentials.ts:453-484`) ไม่ validate `testUrl` เลย และ `validateProviderBaseUrl` (`git-provider.ts:43-86`) ไม่บล็อก loopback (`127.0.0.1`, `localhost`, `::1`), IPv4-mapped IPv6 และ HTTP redirect
3. **IDOR บน Scans, Live Logs, Job Logs, Artifacts และ Engagement Report** (`apps/api/src/routes/scans.ts`, `scan-artifacts.ts`, `engagement-report.ts`) — ไม่กรอง `createdBy` (หรือสิทธิ์ `admin`) ทำให้ผู้ใช้ B อ่าน/ดาวน์โหลดรายงาน/ยกเลิกสแกนของผู้ใช้ A ได้
4. **Templates & Template Sources Mutation ขาด `requireAdmin`** (`apps/api/src/routes/templates.ts`) — `member` แก้ไข/ลบ template ส่วนกลางที่ใช้ร่วมกันได้
5. **Embedded Credentials ใน `repoUrl`/`gitUrl`** (`apps/api/src/services/git-sync.ts:25-47`) — ไม่ปฏิเสธ URL ที่มี `user:pass@` ทำให้ถูกเก็บ plaintext ใน DB

## เป้าหมาย
- บังคับตรวจ ownership (`createdBy === request.user.id || role === 'admin'`) ในทุก route ที่เป็นทรัพยากรรายผู้ใช้ และ `requireAdmin` สำหรับทรัพยากรส่วนกลาง (`templates`, `template-sources`)
- ปิด SSRF ใน `credentials/test` และ `git-provider` และปฏิเสธ embedded credentials ใน `validateGitUrl`
- เพิ่ม route tests ครอบคลุมสิทธิ์ข้ามผู้ใช้และเคส DELETE + FK

## เกณฑ์ยอมรับ (Acceptance)
- [x] เพิ่ม ownership/admin guards ใน `credentials.ts`, `scans.ts`, `scan-artifacts.ts`, `engagement-report.ts`, `templates.ts`, `git.ts`
- [x] ปิด SSRF ใน `credentials.ts` และ `git-provider.ts` + ปฏิเสธ embedded credentials ใน `validateGitUrl`
- [x] เพิ่ม unit/route tests สำหรับ cross-user access (ต้องได้ 403/404) และ SSRF blocked cases
- [x] `npm test`, `npm run typecheck` ผ่าน + rebuild `api` + อัปเดต `apps/web/content/USER_GUIDE.md`
