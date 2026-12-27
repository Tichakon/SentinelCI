# 019 — ปุ่มทดสอบ DefectDojo ใน Credentials แจ้งว่าใช้ไม่ได้กับบัญชีที่ไม่ใช่ admin (403 ทั้งที่ token ใช้ได้)

## ที่มา
ผู้ใช้ตั้งบัญชีเฉพาะ `sentinelci` บน DefectDojo (2.33.7) ให้มีสิทธิ์ Maintainer เฉพาะ Product Type `SentinelCI` เพื่อไม่ให้เห็นโครงการของทีมอื่น แล้วกดปุ่มทดสอบ secret ได้ผล **HTTP 403** ทั้งที่ token ใช้งานได้จริง (การนำเข้าสแกนสำเร็จ และ `/api/v2/product_types/` คืนเฉพาะ Product Type ของตัวเองตามที่ตรวจไว้)

สาเหตุ: ปุ่มทดสอบเรียก `/api/v2/users/?limit=1` ([apps/api/src/routes/credentials.ts](../../apps/api/src/routes/credentials.ts) ราว บรรทัด 453–471) ซึ่ง DefectDojo จำกัดให้ superuser เท่านั้น → บัญชีสิทธิ์ต่ำได้ 403 แล้วระบบแปลผลเป็น "ใช้ไม่ได้" (false negative) ทำให้ผู้ใช้เข้าใจผิดว่า token มีปัญหา

## ข้อเสนอ
1. เปลี่ยน endpoint ทดสอบเป็น `/api/v2/product_types/?limit=1` (ใช้ได้กับบัญชีที่มี membership ใด ๆ และไม่ต้องเป็น admin; บัญชีที่ยังไม่มี membership จะได้ผลว่าง 200 ซึ่งยังแปลว่า token ถูกต้อง)
2. แยกผลให้ชัด: `401` = token ผิด/หมดอายุ, `403` = token ถูกแต่ไม่มีสิทธิ์ endpoint นี้ (บอกตรง ๆ), `200` = ใช้ได้ — และแสดงข้อความภาษาไทยที่อธิบายได้
3. ตรวจปุ่มทดสอบของ secret ชนิดอื่น (SonarQube ฯลฯ) ว่ามี endpoint ที่ต้องใช้สิทธิ์สูงเกินไปแบบเดียวกันหรือไม่

## ขนาดงาน & การคาดการณ์เวลา
- **S** — เสร็จภายในครึ่ง session
- **สิ่งที่อาจยืด:** ต้องมี DefectDojo ที่มีบัญชีสิทธิ์ต่ำให้ทดสอบจริง (ผู้ใช้มีอยู่แล้ว)
- **กติกา:** เป็นงาน API (ไม่ใช่ core logic บังคับ TDD) แต่ควรเพิ่ม unit test ของตัวแปลง status → ข้อความ ถ้าแยกเป็นฟังก์ชันได้

## เกณฑ์เสร็จ
- ปุ่มทดสอบกับบัญชี `sentinelci` (Maintainer เฉพาะ Product Type เดียว) ขึ้น "ใช้ได้"
- token ผิดได้ข้อความ 401 ที่ชัด; ไม่มี secret ถูกพิมพ์ใน log/ข้อความ error
- `npm test` + `npm run typecheck` 0 errors, rebuild api, ตรวจ HTTP/ปุ่มจริง
- อัปเดต `apps/web/content/USER_GUIDE.md` ถ้ามีกล่าวถึงปุ่มทดสอบ

## สิ่งที่ทำ (ปิด 2026-12-27)
- ปุ่มทดสอบใช้ `/api/v2/product_types/?limit=1` และแปลผลใน `apps/api/src/services/defectdojo-check.ts`
- DefectDojo ตอบ 403 (ไม่ใช่ 401) เมื่อ token ผิด จึงแยกจากข้อความตอบกลับด้วย โดยไม่แสดงข้อความนั้นให้ผู้ใช้
- SonarQube และ secret อื่นตรวจแค่รูปแบบ จึงไม่มีปัญหาสิทธิ์แบบเดียวกัน
- ทดสอบกับ DefectDojo ชุดทดลอง: บัญชีสิทธิ์ต่ำผ่าน, token ผิดและบัญชีที่ปิดแล้วแจ้งว่า token ไม่ถูกต้อง
- ยังไม่ได้ลองกับ DefectDojo 2.33.7 ของทีม
