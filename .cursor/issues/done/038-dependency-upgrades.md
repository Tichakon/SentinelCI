# 038 — P2 Security: อัปแพ็กเกจที่มีช่องโหว่

> **ปิดแล้ว 2026-12-27**

## สิ่งที่ทำ
- `@fastify/jwt` 10 (`fast-jwt` 6.3.8), `next` 15.5.31, `drizzle-orm` 0.45, `drizzle-kit` 0.31 และ `vitest` 5
- `overrides` ใน `package.json`: `postcss`, `dompurify`, `semver`, `uuid` เพราะแพ็กเกจแม่ล็อกเวอร์ชันไว้ ลบออกได้เมื่อแพ็กเกจแม่อัปเอง
- Image/Egress Allowlist จำกัด 1,000 รายการ รายการละ 512 ตัวอักษร

## การทดสอบ
- [x] `npm test` + `npm run typecheck` ผ่าน รวมเทสต์ session และการจำกัดการล็อกอินจาก [037](./037-auth-hardening.md)
- [x] `drizzle-kit push` กับสำเนาฐานข้อมูลจริง schema ไม่เปลี่ยนและข้อมูลครบ
- [x] Browser desktop และ ~375px
- [x] สแกนจริงผ่าน 6/6 job และผลเข้า DefectDojo กับ SonarQube
- [x] อัปเดต `CHANGELOG.md` และ `USER_GUIDE.md`

## ก่อนเอาขึ้นเครื่องอื่น
สำรอง DB แล้ว `docker compose up -d --build` ไม่มีการแก้ schema และไม่ต้องตั้งค่าเพิ่ม
