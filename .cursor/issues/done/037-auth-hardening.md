# 037 — P1 Security: เสริมความปลอดภัยการเข้าสู่ระบบ, session และค่าลับเริ่มต้น

> **ปิดแล้ว 2026-12-27**

## ที่มา
รายการที่ [035](./035-close-open-registration-and-scope-scanner-secrets.md) ระบุว่าอยู่นอกขอบเขต

## ปัญหาเดิม
1. ลองรหัสผ่านได้ไม่จำกัด, `scryptSync` บล็อกทั้ง API และเวลาตอบใช้เดาได้ว่าอีเมลใดมีบัญชี
2. ระบบเริ่มทำงานได้ด้วย `JWT_SECRET` / `VAULT_MASTER_KEY` ค่าเริ่มต้นที่เผยแพร่ใน repo
3. Session ไม่มีวันหมดอายุ
4. `postgres`, `redis`, `docker-proxy` ประกาศ `ports:` ทั้งที่ไม่จำเป็น

## สิ่งที่ทำ
- จำกัดการลองภายใน 15 นาที: login ผิด 10 ครั้งต่อ IP+อีเมล และ 50 ครั้งต่อ IP, สมัคร 20 ครั้งต่อ IP, เปลี่ยนรหัสผ่านผิด 10 ครั้งต่อบัญชี (`apps/api/src/services/attempt-limiter.ts`) ตอบ `429` พร้อม `Retry-After`; Redis ล่มจะนับในหน่วยความจำแทน
- `TRUST_PROXY` รับเฉพาะ IP/ช่วง IP จึงปลอม `X-Forwarded-For` เพื่อหลบการจำกัดไม่ได้
- `scrypt` แบบ async และคำนวณเสมอแม้ไม่พบอีเมล
- Session อายุ 7 วัน หน้าเว็บพาไปหน้าเข้าสู่ระบบและพากลับหน้าเดิม
- `api`/`worker` ไม่เริ่มเมื่อค่าลับว่างหรือเป็นค่าเริ่มต้น (`ALLOW_INSECURE_DEFAULTS` สำหรับเครื่องทดลองเท่านั้น); รหัสผ่าน DB ค่าเริ่มต้นเตือนใน log
- สคริปต์ `apps/api/src/scripts/rotate-vault-key.ts` เปลี่ยน `VAULT_MASTER_KEY` โดย credential เดิมไม่หาย

## การทดสอบ
- [x] `npm test` + `npm run typecheck` ผ่าน
- [x] ระบบแยก: ค่าลับไม่ปลอดภัยแล้วไม่เริ่ม, เปลี่ยน key แล้วข้อมูลครบ, Redis ล่ม, คำขอพร้อมกัน, สแกนจริง
- [x] Browser desktop และ ~375px
- [x] สแกนจริงผ่าน 6/6 job และผลเข้า DefectDojo กับ SonarQube
- [x] อัปเดต `USER_GUIDE.md`, `docs/DEPLOYMENT.md`, `.env.example`, `CHANGELOG.md`
- ยังไม่ได้ทดสอบ `TRUST_PROXY` หลัง Reverse Proxy จริง (มีเฉพาะ unit test)

## ก่อนเอาขึ้นเครื่องอื่น
1. สำรอง DB และตั้ง `JWT_SECRET` ใหม่ (อย่างน้อย 32 ตัวอักษร)
2. ถ้าใช้ `VAULT_MASTER_KEY` ค่าเริ่มต้นอยู่ ให้ทำตามหัวข้อ "เปลี่ยน `VAULT_MASTER_KEY`" ใน `docs/DEPLOYMENT.md` ห้ามแก้ค่าตรง ๆ
3. `docker compose up -d --build` แล้วทุกคนเข้าสู่ระบบใหม่หนึ่งครั้ง
4. ถ้าอยู่หลัง Reverse Proxy ให้ตั้ง `TRUST_PROXY`
