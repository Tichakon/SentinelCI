# 028 — แก้บั๊ก Report Parsers (Trivy Secrets / EOL / SARIF) และ Web UX

**ขนาด:** M (1–2 sessions)
**สถานะ:** เปิด — **P1 Accuracy & UX**

## ปัญหา
**ฝั่ง Report Parsers (`packages/report-summary`):**
1. **Trivy JSON Parser ละทิ้ง `Results[*].Secrets` 100%** (`detector.ts:221-321`) และไม่กรอง `Misconfigurations[*].Status === 'PASS'` + ปฏิเสธรายงานสะอาดที่ไม่มี `Results`
2. **EOL/EOS (`eol.ts`)** — รายงาน React 15–18 / Node 1–3 เป็น `supported` เพราะไม่เช็ก `eos` เมื่อ `eol` เป็น `null`, Crash ด้วย `TypeError` เมื่อเจอ `FROM constructor:1.0` (ไม่ได้ใช้ `Object.hasOwn`), และส่ง `${imageName}:${tag}` เข้า extractor ทำให้สกัดเลขเวอร์ชันจาก `alpine3.19` ผิด
3. **SARIF Parser (`sarif.ts:92,116`)** — Crash ด้วย `TypeError` เมื่อ `level` หรือ `message.text` ไม่ใช่ string ทำให้ `parseReportAuto` ทิ้งรายงานทั้งไฟล์

**ฝั่ง Web UX (`apps/web`):**
4. **หน้า `/scans/new` ส่ง `ignorePaths: []` เมื่อช่องว่าง** (`scans/new/page.tsx:250`) — ไปล้างค่า `ignorePaths` เริ่มต้นของโปรเจกต์ทิ้ง
5. **SSE Log Stream เปิดค้างถาวรแม้สแกนจบแล้ว** (`scans/[id]/page.tsx:219`, `api.ts:453-484`) และ retry ไม่รู้จบเมื่อได้ 401/404
6. **ลบ Credential ที่ผูก DefectDojo ไม่ได้ปลดค่าใน DB** (`settings/page.tsx:75,294-298`, `credentials.ts:493`) — โหลดหน้าใหม่ยังส่ง UUID ที่ถูกลบกลับไป
7. **UX ย่อย:** ลบ Group ที่กำลังกรองอยู่บน `/projects` แล้วขึ้น "ยังไม่มีโปรเจกต์ในระบบ", `YamlEditor` ค้าง `"Validating..."` เมื่อลบข้อความออกหมด, Error ใน Modal ลบถูกซ่อนหลัง backdrop, `BranchPicker` ยัด `main` ไว้บนสุดแม้ repo ใช้ `master`, `RootLayout` ขาด `min-w-0`

## เกณฑ์ยอมรับ (Acceptance)
- [x] เขียน TDD tests และแก้ `detector.ts`, `eol.ts`, `sarif.ts` ใน `packages/report-summary`
- [x] แก้ `/scans/new` (omit `ignorePaths` เมื่อไม่ได้แก้/เว้นว่าง), หยุด SSE เมื่อสแกนจบหรือได้ 4xx, เคลียร์ `defectdojoConfig.credentialId` เมื่อลบ credential
- [x] แก้ UX บน `/projects`, `/templates`, `YamlEditor`, `BranchPicker`, `RootLayout`
- [x] `npm test`, `npm run typecheck` ผ่าน + rebuild Docker + ตรวจ browser จริง desktop & ~375px + อัปเดต `apps/web/content/USER_GUIDE.md`
