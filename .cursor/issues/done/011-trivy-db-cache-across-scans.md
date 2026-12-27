# 011 — Trivy โหลด Vulnerability DB ใหม่ทุกสแกน: ทำ cache ข้ามสแกน

## ที่มา / ปัญหา
Job `trivy-fs` ใน Pipeline Template ชี้ `--cache-dir /workspace/.trivy-cache` แล้ว `rm -rf` ทิ้งตอนจบ
(เพราะ Job Container เป็น `ReadonlyRootfs: true` และต้องไม่ให้ cache หลุดเป็น artifact)
`/workspace` เป็นโฟลเดอร์แยกต่อสแกน (`scanner-ws-*`) ดังนั้น **ทุกสแกนต้องโหลด DB ช่องโหว่ + checks bundle ของ misconfig ใหม่**
— ในสภาพแวดล้อมที่เครือข่ายช้า (เครื่อง dev ใช้ Podman) ทำให้สแกนดูเหมือนค้างหลายนาที และเสียแบนด์วิดท์ซ้ำ

ภายในสแกนเดียวโหลดครั้งเดียวอยู่แล้ว (คำสั่งที่สองใช้ `--skip-db-update`) ปัญหาคือข้ามสแกน

## เป้าหมาย
- สแกนที่สองเป็นต้นไปไม่ต้องโหลด DB ซ้ำ (ใช้ cache ที่ยังไม่เก่าเกินกำหนด)
- ไม่ลดความปลอดภัยของ Job Container

## ทางเลือกที่ต้องตัดสินใจ (ยังไม่เลือก)
1. **Volume cache แชร์ข้ามสแกน** — เมานต์ volume `trivy_cache` เข้า Job Container เฉพาะ job ที่ใช้ image `aquasec/trivy`
   - ข้อดี: ง่าย / ข้อเสีย: เพิ่ม mount ให้ Job Container (แตะ Sandbox Policy) และ job หลายตัวเขียนพร้อมกันอาจชน
2. **Job แยกอัปเดต DB ตามรอบเวลา (ฝั่ง worker/api)** แล้วเมานต์ DB แบบ **อ่านอย่างเดียว** (`:ro`) ให้ job สแกน ใช้ `--skip-db-update`
   - ข้อดี: Job Container เขียนไม่ได้จึงปลอดภัยกว่า / ข้อเสีย: ต้องมีตัวจัดรอบอัปเดตและปุ่ม/สถานะใน `/settings`
3. **Mirror ภายใน** (`--db-repository`) ชี้ registry ภายในองค์กร — เหมาะกับ production ที่มี mirror อยู่แล้ว ไม่ต้องแก้โค้ด แค่ปรับ template + allowlist

## หมายเหตุเรื่อง Proxy
Trivy (เขียนด้วย Go) ใช้ `HTTP_PROXY` / `HTTPS_PROXY` ที่ worker ฉีดให้ Job Container อยู่แล้ว ([runner.ts:149-153](../../apps/worker/src/runner.ts#L149-L153))
จึงออกอินเทอร์เน็ตผ่าน Squid ได้ ต้องมีโดเมนใน Egress Allowlist: `mirror.gcr.io`, `ghcr.io`, `pkg-containers.githubusercontent.com` (และ `.aquasecurity.github.io` สำหรับบางเวอร์ชัน)

## ขนาดงาน & การคาดการณ์เวลา
- **M** — เสร็จภายใน session เดียว + รอตรวจรับ
- **สิ่งที่อาจยืด:** ผู้ใช้ต้องเลือกทางเลือก 1/2/3 ก่อน (ทางเลือก 2 โตเป็น M–L), รอ pull image/โหลด DB รอบแรกบนเครือข่ายช้า, ต้องทดสอบสแกนซ้ำ 2 รอบเพื่อพิสูจน์ว่า cache ทำงานจริง
- **ต้องขออนุมัติก่อนแก้:** เพิ่ม mount ให้ Job Container ถือเป็นการแตะ Sandbox Policy ตามกฎโปรเจกต์ (ทางเลือก 1 และ 2)

## เกณฑ์เสร็จ
- สแกนครั้งที่สองของโปรเจกต์ใดก็ได้ไม่โหลด DB ใหม่ (พิสูจน์จาก log ของ job และ proxy access log)
- Job Container ยัง `Privileged: false`, `CapDrop: ['ALL']`, `no-new-privileges`, `ReadonlyRootfs: true`
- cache ไม่หลุดเป็น artifact และไม่มี secret ใน log
- อัปเดต `apps/web/content/USER_GUIDE.md` (ตัวอย่าง Pipeline และเรื่อง Egress Allowlist ของ Trivy)
- `npm test` + `npm run typecheck` ผ่าน, rebuild worker, ตรวจสแกนจริง

## สิ่งที่ทำ (ปิด 2026-12-27) — ทางเลือก 2 ผู้ใช้อนุมัติ mount แบบอ่านอย่างเดียวแล้ว
- worker โหลดฐานข้อมูลลง volume `trivy_db` ด้วย container ที่มีข้อจำกัดเดียวกับ job และคำสั่งตายตัว เมื่อเก่าเกิน 24 ชั่วโมง (ตอนมีสแกนที่ใช้ Trivy ไม่มีตัวจับเวลาแยก)
- โหลดลงโฟลเดอร์ใหม่ ตรวจว่าครบ แล้วเปลี่ยนชื่อ ชุดเดิมลบหลังมีชุดใหม่ 2 ชั่วโมง
- job ที่ใช้ `aquasec/trivy` ได้ mount `/trivy-db` แบบอ่านอย่างเดียว แล้วลิงก์เข้า `/workspace/.trivy-cache` ซึ่ง template เดิมใช้อยู่ จึงไม่ต้องแก้ template
- อัปเดตไม่ได้: ใช้ชุดเดิมไม่เกิน 7 วันพร้อมคำเตือน ลองใหม่ทุก 15 นาที เกินกว่านั้นกลับไปโหลดเองแบบเดิม
- ทดสอบในระบบแยก: สแกนพร้อมกันโหลดครั้งเดียว, ผลพบเท่ากับการโหลดเอง, job เขียนหรือลบฐานข้อมูลไม่ได้, กรณีอัปเดตล้มเหลว/หมดอายุ/กลับมาอัปเดต
- ระบบหลักในเครื่อง: สแกนจริงรอบสอง `trivy-fs` เหลือ 3.3 วินาที (เดิม 15–24) ไม่มีการโหลดจาก `mirror.gcr.io` และผลพบตรงกับก่อนแก้ทุกรายการ
- job ที่ตั้งแหล่งฐานข้อมูล/ชุดกฎเอง หรือสั่งอัปเดตเอง ผ่าน `variables:` หรือ `script:` ไม่ใช้ชุดกลาง ค่าของผู้ใช้จึงไม่ถูกข้ามแบบเงียบ ๆ
- **ยังไม่ครอบคลุม:** ค่าเดียวกันที่อยู่ในไฟล์ `trivy.yaml` ของ repo

### ข้อจำกัดเดิมที่พบ (ไม่ได้แก้)
- `trivy rootfs` กับไฟล์ `.jar` ล้ม เพราะฐานข้อมูล Java ใหญ่กว่า `/tmp` 512 MB ของ Job Container ส่วน `trivy fs` ที่ template ใช้ไม่อ่าน `.jar` จึงไม่กระทบ
