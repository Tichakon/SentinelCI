# 014 — Job `gitleaks-html` ใช้ image `returntocorp/semgrep` เพียงเพื่อรัน python: เปลี่ยนเป็น `python:3.12-alpine`

## ที่มา
ใน Pipeline ที่ใช้งานอยู่ job `gitleaks-html` (stage `report`) ใช้ `image: returntocorp/semgrep:latest` เพื่อรัน `python3` สร้างรายงาน HTML จาก `gitleaks-report.json` อย่างเดียว
ทั้งที่ image ใหญ่และต้อง pull ซ้ำ (เครื่อง dev เครือข่ายช้า) ขณะที่ `sonarqube-export` ใช้ `python:3.12-alpine` ซึ่งเบากว่ามาก และอยู่ใน Image Allowlist อยู่แล้วตามคู่มือ

## ข้อเสนอ
เปลี่ยน `image:` ของ `gitleaks-html` เป็น
```yaml
image:
  name: python:3.12-alpine
  entrypoint: [""]
```
สคริปต์ที่ใช้มีแค่ `json`, `html`, `os` (stdlib) จึงรันบน alpine ได้เลย

## สิ่งที่ต้องตรวจก่อนทำ
- Pipeline นี้อยู่ที่ไหนบ้าง: ค้นใน repo ไม่พบ `gitleaks-html` ในไฟล์โค้ด/คู่มือ แปลว่าน่าจะอยู่ใน **Template ที่เก็บในฐานข้อมูล** (แก้ผ่านหน้า `/templates`) ไม่ใช่ใน repo ต้องหาว่า Starter Template ต้นทางอยู่ที่ใด (ถ้ามี) แล้วแก้ที่นั้นด้วย เพื่อให้โปรเจกต์ใหม่ได้ค่าใหม่
- ตรวจว่า `python:3.12-alpine` อยู่ใน Image Allowlist ของ `/settings` แล้ว

## ขนาดงาน & การคาดการณ์เวลา
- **S** — เสร็จภายในไม่กี่นาทีถึงครึ่ง session
- **สิ่งที่อาจยืด:** ต้องหา Starter Template ต้นทาง, รอ pull image ครั้งแรก, และสแกนทดสอบ 1 รอบเพื่อดูว่ารายงาน `gitleaks-report.html` ยังออกครบ

## เกณฑ์เสร็จ
- `gitleaks-html` รันบน `python:3.12-alpine` และได้ `gitleaks-report.html` เหมือนเดิม
- อัปเดตตัวอย่างใน `apps/web/content/USER_GUIDE.md` ถ้ามีกล่าวถึง
- ตรวจสแกนจริง 1 รอบ

## สิ่งที่ทำ (ปิด 2026-12-27)
- แก้ template เริ่มต้นใน `apps/api/src/services/bootstrap-defaults.ts` (ใช้กับระบบติดตั้งใหม่) และ `custom-security.yml` ในฐานข้อมูลของเครื่องนี้
- ระบบอื่นที่ติดตั้งไปแล้วต้องแก้เองที่หน้า `/templates` เพราะ template เริ่มต้นใส่ให้เฉพาะฐานข้อมูลว่าง
- สแกนจริง 6/6 job ผ่าน รายงานตรงกับรอบก่อนทุกไบต์ และข้อมูลจำลองที่มีรายการพบได้ผลตรงกันทั้งสอง image
- `semgrep-sast` ยังต้องใช้ image Semgrep จึงยังต้องดึง image นั้นอยู่ใน pipeline นี้
