# 041 — สมาชิกใช้ YAML Override สแกนไม่ได้

> **ปิดแล้ว 2026-12-27**

## ปัญหาเดิม
หน้า New Scan นำ YAML Override ไปสร้างเป็น template ส่วนกลางใน `/overrides` ก่อนสแกน ซึ่งจำกัดเฉพาะ Admin สมาชิกจึงได้ 403 ส่วนของ Admin กลายเป็น template ที่ทุกคนเห็น

## สิ่งที่ทำ
- เพิ่ม `scans.yaml_override` (ว่างได้) เก็บ YAML ไว้กับสแกนครั้งนั้น ไม่สร้าง template อีก
- worker เลือก YAML ตามลำดับ override → template → `.gitlab-ci.yml` ใน `apps/worker/src/pipeline-source.ts` แล้วตรวจนโยบายเหมือนเดิม
- ปุ่ม "สแกนอีกครั้ง" ดึง override เดิมกลับมา และแจ้งเตือนถ้าเปิด override แต่ไม่ได้กรอก (เดิมใช้ template แบบเงียบ ๆ)

## การทดสอบ
- [x] `npm test` + `npm run typecheck` ผ่าน
- [x] ระบบแยก: สมาชิกสแกนด้วย override ผ่าน, image นอก allowlist และ DinD ถูกบล็อก, YAML ผิดรูปแบบแจ้งข้อผิดพลาด
- [x] `drizzle-kit push` บนสำเนาฐานข้อมูล ข้อมูลเดิมไม่เปลี่ยน
- [x] กดสแกนผ่านหน้าเว็บที่ ~375px และเปิดหน้า desktop
- [x] ระบบหลักในเครื่อง: สแกนจริงด้วย override ผ่าน 6/6 job และผลเข้า DefectDojo กับ SonarQube
