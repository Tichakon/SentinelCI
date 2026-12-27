# 036 — ผูก `scanner_secret` กับโปรเจกต์ และแชร์ให้ member

## ที่มา
แยกจาก Phase B ของ [035](./done/035-close-open-registration-and-scope-scanner-secrets.md) ซึ่งทำให้สแกนได้รับเฉพาะ `scanner_secret` ของเจ้าของสแกนแล้ว
ที่ยังขาด: secret ทุกตัวของเจ้าของเข้าทุกสแกนของคนนั้น เลือกตามโปรเจกต์ไม่ได้ และ member ใช้ token ร่วมกับ admin ไม่ได้

## ขอบเขต
- เลือกได้ว่าโปรเจกต์ใดใช้ `scanner_secret` ตัวใด และฉีดเฉพาะตัวที่ผูกไว้
- รองรับ secret ที่ admin แชร์ให้ member ใช้
- เกี่ยวข้องกับ [013](./013-scanner-secret-key-collision-and-scoping.md) (key ซ้ำทับกัน) ควรพิจารณาทำด้วยกัน

## คำถามเปิด
1. อนุมัติแก้ schema หรือไม่ (ต้องถามก่อนเริ่ม)
2. แชร์ secret ให้ member แบบใด — ถ้าจำกัดเฉพาะ template ของ admin ต้องตรวจ `include: local` ก่อน เพราะไฟล์จาก repo อาจแทรกคำสั่งเข้า template ได้
3. credential เดิมที่ยังไม่ผูกโปรเจกต์จะให้ทำงานแบบเดิมหรือหยุดฉีด

## ขนาดงาน & การคาดการณ์เวลา
- **M–L** — 1 session + รอตรวจรับ
- **สิ่งที่อาจยืด:** รออนุมัติ schema, รอเลือก mockup

## ข้อควรระวัง
- เป็น security boundary → **TDD: เขียนเทสต์ที่ fail ก่อน**
- secret ที่แชร์ให้ member ถือว่า member อ่านค่าได้ ถ้า member เขียนคำสั่งใน job เองได้

## เกณฑ์เสร็จ
- [ ] สแกนได้รับเฉพาะ secret ที่ผูกกับโปรเจกต์นั้น
- [ ] member ใช้ secret ที่ถูกแชร์ได้ และไม่ได้รับ secret ที่ไม่ได้แชร์
- [ ] ลบโปรเจกต์หรือ credential แล้วไม่มีการผูกค้าง (มีเทสต์ lifecycle)
- [ ] อัปเดต `USER_GUIDE.md`, `npm test` + `npm run typecheck` ผ่าน, ตรวจ browser desktop และ ~375px
