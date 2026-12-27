# 013 — `scanner_secret` ที่ key ซ้ำกันทับกันแบบสุ่ม และถูกฉีดให้ทุกสแกนทุกโปรเจกต์

> **ปิดแล้ว 2026-12-27** ทำรวมกับ [036](./036-bind-scanner-secrets-to-projects.md): เลือก key ซ้ำในโปรเจกต์เดียวไม่ได้ และ worker เรียงลำดับแน่นอนพร้อมเตือนเฉพาะชื่อ
>
> **อัปเดต 2026-12-27:** การจำกัดขอบเขต secret (ข้อ 3–4 และแนวทาง "เต็มรูปแบบ") ย้ายไปทำใน [035](./035-close-open-registration-and-scope-scanner-secrets.md) (P0) — issue นี้เหลือเฉพาะ key ซ้ำและลำดับไม่แน่นอน (ข้อ 1–2)

## ที่มา / ปัญหา
`loadResolvedSecrets()` ใน [apps/worker/src/index.ts:135-207](../../../apps/worker/src/index.ts#L135-L207) ดึง credential ประเภท `scanner_secret` **ทุกอัน** มาฉีดเป็น env เข้า Job Container ของทุกสแกน

1. **key ชนกันแล้วทับ:** ถ้ามี 2 อันที่ใช้ key เดียวกัน (เช่น `SONAR_TOKEN` ของ SonarQube 2 เซิร์ฟเวอร์) `scannerEnv[k] = v` ตัวที่วนทีหลังทับตัวแรก
2. **ลำดับไม่แน่นอน:** `db.select().from(credentials)` ไม่มี `ORDER BY` จึงไม่รับประกันว่าตัวไหนชนะ — ไม่มี error ไม่มี warning
3. **ไม่มี scope ต่อโปรเจกต์:** เลือก "โปรเจกต์ A ใช้ SonarQube ตัว 1, โปรเจกต์ B ใช้ตัว 2" ไม่ได้
4. **secret หลุดเข้า job ที่ไม่ได้ใช้:** ทุก job เห็น secret ทั้งหมด (ความเสี่ยงด้านความปลอดภัยเมื่อ Pipeline ของ repo ที่สแกนไม่น่าไว้ใจ)

กรณีใช้ SonarQube เซิร์ฟเวอร์เดียว/token เดียวไม่เจอปัญหา

## แนวทางที่คิดไว้ (ยังไม่เลือก)
- **ขั้นต่ำ:** เรียงลำดับแบบกำหนดแน่นอน (`ORDER BY created_at`) + log เตือน (ระบุเฉพาะ **ชื่อ credential และชื่อ key** ห้ามพิมพ์ค่า) เมื่อ key ซ้ำ + ตรวจตอนบันทึก credential ใน API ให้เตือน/ปฏิเสธเมื่อ key ซ้ำกับของเดิม
- **เต็มรูปแบบ:** ผูก `scanner_secret` กับโปรเจกต์/กลุ่ม (หรือเลือกตอนสั่งสแกนแบบเดียวกับ `git_pat`) และฉีดเฉพาะที่เลือก — ต้องแก้ schema + API + UI
- ทั้งสองแบบต้องคงการ `[MASKED]` ทุกค่า และเก็บเข้ารหัสผ่าน `encryptSecret` ตามเดิม

## ขนาดงาน & การคาดการณ์เวลา
- **ขั้นต่ำ: S–M** เสร็จใน session เดียว (TDD ที่ฟังก์ชันรวม env ใน `apps/worker`)
- **เต็มรูปแบบ: M–L** แบ่ง 2 sessions
- **สิ่งที่อาจยืด:** การแก้ `packages/db/src/schema.ts` (ต้องถามผู้ใช้ก่อน เพราะเป็น Schema/Migration), การตัดสินใจเรื่อง UI (รอ mockup), ต้อง `drizzle-kit push` และ rebuild หลาย service

## ข้อควรระวัง
- เป็น security boundary ใน `apps/worker` → **TDD ก่อนเขียนโค้ด**
- ห้าม print/log ค่า secret; ห้ามเก็บ plaintext ใน DB

## เกณฑ์เสร็จ
- key ซ้ำไม่ทับแบบเงียบ ๆ (มีผลที่คาดเดาได้ + แจ้งเตือน)
- (เต็มรูปแบบ) secret ถูกฉีดเฉพาะสแกนที่ผูกไว้
- เทสต์ครอบคลุมกรณี key ซ้ำ/ลำดับ/mask, อัปเดต `apps/web/content/USER_GUIDE.md`
- `npm test` + `npm run typecheck` ผ่าน, rebuild worker/api, ตรวจสแกนจริง
