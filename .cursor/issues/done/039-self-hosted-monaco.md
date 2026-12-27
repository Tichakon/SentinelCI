# 039 — P3 Security: เสิร์ฟตัวแก้ไข YAML จากระบบเราเอง

> **ปิดแล้ว 2026-12-27**

## ปัญหาเดิม
`@monaco-editor/react` โหลด Monaco จาก CDN สาธารณะ ซึ่งมี `dompurify` รุ่นเก่า และใช้ไม่ได้เมื่อเครื่องผู้ใช้ออกอินเทอร์เน็ตไม่ได้

## สิ่งที่ทำ
- `apps/web/src/components/monaco-local.ts` build Monaco รวมกับเว็บ โหลดเฉพาะหน้าที่เปิดตัวแก้ไข
- Monaco ฝัง `dompurify` ไว้ในไฟล์ตัวเอง `overrides` จึงไม่มีผล; `next.config.ts` สลับเป็น `dompurify` 3.5.2 ตอน build และมีเทสต์เตือนถ้า Monaco เปลี่ยน path
- ล็อก `monaco-editor` เป็นเวอร์ชันตรง เพราะอ้าง path ภายใน

## การทดสอบ
- [x] `npm test` + `npm run typecheck` ผ่าน
- [x] Bundle มีเฉพาะ `dompurify` 3.5.2 และเบราว์เซอร์ไม่เรียก CDN
- [x] สี YAML, พิมพ์, ค้นหา, ตรวจ policy และ worker ทำงาน ทั้ง desktop และ ~375px
- [x] ใช้งานบนระบบหลักในเครื่องแล้ว

## ก่อนเอาขึ้นเครื่องอื่น
`docker compose up -d --build web` ไม่ต้องตั้งค่าเพิ่ม
