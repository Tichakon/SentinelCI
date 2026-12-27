# 010 — ตรวจมาตรฐานโครงสร้างโปรเจกต์ (Project Readiness Check) ทั้งใน Pipeline และใน SentinelCI

## สถานะรอบแรก (2026-12-27): ทำเสร็จแล้ว
เปลี่ยนลำดับจากแผนเดิม: ทำการ์ดในหน้าผลสแกนก่อน (Phase B แบบย่อ) เพราะใช้ได้กับทุกโปรเจกต์โดยไม่ต้องแก้ template

- ตรวจ 5 ข้อ: lockfile ของ Node.js, การล็อกเวอร์ชัน Python, ไฟล์ `.env` ใน repo, `.gitignore`, `.dockerignore`
- ไม่ทำข้อที่เครื่องมือเดิมเตือนอยู่แล้ว (`:latest`, รันเป็น root, private key)
- กฎอยู่ใน `packages/report-summary/src/readiness.ts`, อ่านไฟล์ใน `apps/worker/src/readiness-scan.ts`, การ์ด `apps/web/src/components/ReadinessCard.tsx`
- เก็บผลที่คอลัมน์ `scans.readiness_report_json` แจ้งเตือนอย่างเดียว ไม่ทำให้สแกนล้ม ถือว่าทุกโปรเจกต์เป็น app

**เหลือไว้รอบสอง (ทำเมื่อมีคนต้องการ):** เปิด/ปิดรายข้อในหน้า `/settings`, เลือกประเภท app/library, ทำให้สแกนล้มเมื่อไม่ผ่าน, job ใน pipeline ที่ส่งผลเป็น SARIF เข้า DefectDojo

---

## ที่มา / เป้าหมาย
ผู้ใช้ต้องการให้ SentinelCI ตรวจได้ว่าโปรเจกต์ "ขาดอะไร" ก่อนหรือควบคู่กับการสแกนความปลอดภัย เช่น
- Node.js ไม่มี `package-lock.json` → ตัวสแกน SCA (Trivy) จะตรวจ transitive dependency ไม่ครบ
- Python ที่มี `requirements.txt` แต่ไม่ pin เวอร์ชัน หรือไม่มี lockfile
- `Dockerfile` ที่ใช้ tag `:latest` หรือรันเป็น root
- ไม่มี `.gitignore` / มี `.env` หรือ private key หลุดเข้า repo
- ไม่มี `README.md` / `SECURITY.md` (แนะนำเท่านั้น)

แนวทางที่ตกลงกันในแชทคือทำ **2 ทาง** ซึ่งเป็นคนละเฟส:
- **Phase A — Pipeline job:** เพิ่ม job มาตรฐานใน Pipeline Template ที่รันใน container ปกติ แล้วส่งผลออกเป็น **SARIF** ให้ระบบ Report Summary และ DefectDojo รับต่อได้เลย
- **Phase B — Built-in ใน SentinelCI:** ให้ `worker` ตรวจโครงสร้างหลัง `git clone` อัตโนมัติ แล้วแสดงเป็นการ์ด **Project Readiness** บนหน้าผลสแกน

---

## ขนาดงาน & การคาดการณ์เวลา
- **รวม: L** — แบ่งเป็น 2 sessions
  - **Phase A: S** — เสร็จภายใน session เดียว (งานหลักคือ script + job + mapping SARIF) รอ build image ของ job ใหม่ประมาณ 1 รอบ
  - **Phase B: M–L** — เสร็จใน session เดียวได้ถ้ากฎไม่เกิน 2 ภาษาในรอบแรก ยืดได้เมื่อมีการตัดสินใจเรื่อง UI (รอ mockup ที่ผู้ใช้เลือก) และเมื่อต้องแก้ schema/API หลายจุด
- **สิ่งที่อาจยืด:** การตัดสินใจเรื่อง app/library (ดูหัวข้อคำถามเปิด), การเลือกภาษาในรอบแรก, และการแก้ `packages/db/src/schema.ts` (ถ้าต้องเก็บผลตรวจในตาราง)

---

## หลักการออกแบบ (ใช้ร่วมกันทั้งสองเฟส)
1. **Detect-then-check:** ตรวจว่าโปรเจกต์ใช้ภาษา/เครื่องมืออะไรจากไฟล์บ่งชี้ก่อน แล้วค่อยใช้ชุดกฎของภาษานั้น (ไม่ผูกกับภาษาใดภาษาหนึ่ง)
2. **กฎเป็นข้อมูล ไม่ใช่โค้ด:** เก็บกฎเป็นไฟล์คอนฟิก (YAML) รูปแบบ `ไฟล์บ่งชี้ → ไฟล์ที่ควรมี / เงื่อนไข → ระดับความรุนแรง` เพิ่มภาษาใหม่ได้โดยไม่แก้โค้ดหลัก
3. **แยก app / library:** กฎ lockfile ขึ้นกับประเภทโปรเจกต์ (แอปควร commit lockfile เสมอ, ไลบรารีบางภาษาตั้งใจไม่ commit) ให้ผู้ใช้ระบุประเภทได้ หรือให้ค่าเริ่มต้นเป็น `app`
4. **ไม่รันโค้ดของ repo:** การตรวจทั้งหมดอ่านไฟล์อย่างเดียว ห้าม `npm install` / `pip install` หรือ execute สคริปต์จาก repo
5. **ห้ามแสดงเนื้อความลับ:** การตรวจ secret / `.env` รายงานเฉพาะ **path + ประเภทที่พบ** เท่านั้น ห้ามพิมพ์ค่าที่อยู่ในไฟล์ (ผ่าน `[MASKED]` ตามกฎ Secrets handling)
6. **Sandbox เดิม:** Phase A รันใน Job Container ที่คงค่าความปลอดภัยเดิมทั้งหมด (`Privileged: false`, `CapDrop: ['ALL']`, `no-new-privileges:true`, `ReadonlyRootfs: true`, Egress Allowlist) — ห้ามลดระดับเพื่อให้ job นี้ทำงานได้

---

## Phase A — Pipeline job มาตรฐาน (ขนาด S)

### ขอบเขต
- เพิ่ม script ตรวจโครงสร้าง (เช่น `scripts/project-standards.mjs` หรือ Python ขนาดเล็ก) ใน Template ของ SentinelCI
- เพิ่ม job `project-standards` ใน `.gitlab-ci.yml` template แบบ opt-in (ไม่บังคับทุก repo)
- ผลลัพธ์เป็นไฟล์ **SARIF 2.1.0** ที่ `artifacts: paths`
  - แต่ละข้อที่ไม่ผ่านเป็น 1 result โดยมี `ruleId` (เช่น `STD-NODE-001`), `level` (`error` / `warning` / `note`) และ `locations` ชี้ไปที่ไฟล์ที่เกี่ยวข้อง
- ให้ `packages/report-summary` อ่าน SARIF นี้ได้ (มี parser SARIF อยู่แล้ว) และไม่ต้องเพิ่ม scan type ใหม่ใน DefectDojo — ใช้ `scan_type` เดิมของ SARIF
- ตัวอย่างใน `/guide` (ส่วน `.gitlab-ci.yml` ที่รองรับ) เพิ่มวิธีเปิดใช้ job นี้

### เกณฑ์ผ่าน (Acceptance)
- repo ตัวอย่างที่ไม่มี `package-lock.json` ได้ result `STD-NODE-*` ใน SARIF
- repo ที่มีครบ ไม่ได้ result ที่เป็น `error`
- job รันผ่านใน sandbox เดิมโดยไม่ต้องเปิดสิทธิ์เพิ่ม

---

## Phase B — Built-in Project Readiness ใน SentinelCI (ขนาด M–L)

### ขอบเขต
- **Worker:** หลัง `git clone` และก่อนรัน scan job ให้ตรวจโครงสร้างด้วยกฎชุดเดียวกับ Phase A (ใช้ rules YAML ร่วมกันเพื่อไม่ให้ผลไม่ตรงกัน) เก็บผลเป็น JSON ไม่เก็บเนื้อไฟล์
- **การเก็บผล:** เก็บผลในผลสแกนนั้น ๆ (เช่น ใน `scans` หรือตารางใหม่ `scan_readiness_checks`) ต้องอ่านผลย้อนหลังได้ ถ้าต้องเพิ่มตารางให้ทำ migration ผ่าน `drizzle-kit push` และถือว่าเป็นงานที่ต้องถามผู้ใช้ก่อนเริ่ม
- **API:** `GET /api/scans/:id/readiness` คืนรายการ `{ stack, ruleId, status (pass/fail/skip), severity, message, path }`
- **UI:** การ์ด **Project Readiness** ในหน้า `/scans/[id]` แสดง
  - stack ที่ตรวจพบ
  - จำนวนที่ผ่าน / ไม่ผ่าน
  - รายการที่ไม่ผ่านพร้อมคำแนะนำสั้น ๆ (เช่น "ไม่พบ `package-lock.json` — รัน `npm install` แล้ว commit ไฟล์นี้")
  - ออกแบบ responsive ที่ ~375px (`min-w-0`, wrap/truncate)
  - ใช้ Mockup 2–3 แบบให้ผู้ใช้เลือกก่อน implement (ตามกฎ UI ของโปรเจกต์)
- **การตั้งค่า:** หน้า `/settings` เปิด/ปิดกฎเป็นรายข้อ และเลือกประเภทโปรเจกต์ (app / library) ได้ — ค่าเริ่มต้นเปิดเฉพาะข้อที่ `error` ก่อน
- **Blocking mode (ตัวเลือกเปิดเอง ค่าเริ่มต้นปิด):** ถ้าเปิด ผลสแกนจะถูกทำเครื่องหมาย fail เมื่อมีข้อ `error` — ค่าเริ่มต้นต้อง **ไม่** ทำให้การสแกนเดิมล้มเหลว

### ภาษาในรอบแรก (แนะนำ)
- **Node.js** (`package.json`) และ **Docker** (`Dockerfile`) ก่อน เพราะเป็นกรณีที่พบบ่อยและกฎชัด
- **Python** ตามมาในรอบถัดไปหรือรวมในรอบนี้ถ้าเวลาพอ (ต้องตัดสินใจก่อนเริ่ม)
- ภาษาอื่น (Go, Java, PHP, Ruby, Rust, .NET) เป็น non-goal ของรอบนี้ แต่โครงสร้างกฎต้องรองรับการเพิ่มทีหลัง

### ไม่อยู่ในขอบเขต (Non-goals)
- ไม่แก้ไขไฟล์ใน repo อัตโนมัติ (เช่น ไม่ auto-generate lockfile หรือ `.gitignore`)
- ไม่ fail การสแกนเดิมโดยค่าเริ่มต้น
- ไม่ตรวจคุณภาพโค้ดหรือ lint

---

## คำถามเปิด (ต้องตอบก่อนเริ่มทำ Phase B)
1. ภาษาในรอบแรกมีอะไรบ้าง (เสนอ Node.js + Docker)
2. ค่าเริ่มต้นของประเภทโปรเจกต์คือ `app` ใช่หรือไม่
3. Blocking mode ต้องการหรือไม่ในรอบแรก หรือให้เป็น advisory อย่างเดียวก่อน
4. เก็บผลตรวจในตารางใหม่ หรือเก็บเป็นส่วนหนึ่งของ `scans` ที่มีอยู่

---

## Acceptance รวม
- [ ] Phase A: SARIF ของ `project-standards` ถูกอ่านและแสดงในหน้า Report Summary ได้
- [ ] Phase B: การ์ด Project Readiness แสดงผลถูกต้องบน desktop และ ~375px ไม่มี runtime error
- [ ] ไม่มีการพิมพ์เนื้อ secret / `.env` ลง log, SSE, DB หรือ SARIF
- [ ] Sandbox ของ scanner ไม่ถูกลดระดับ (ตรวจ `Privileged`, `CapDrop`, `ReadonlyRootfs`, `no-new-privileges`)
- [ ] `npm test` และ `npm run typecheck` ผ่าน 0 errors
- [ ] Core logic (rules evaluator, stack detector, SARIF mapper) เขียนเทสต์ก่อนโค้ดตามกฎ TDD
- [ ] `docker compose up -d --build` แล้วตรวจ HTTP จริงที่ `http://localhost:3010` และ `http://localhost:4000/api/health`
- [ ] อัปเดต `apps/web/content/USER_GUIDE.md` (ภาษาไทย) ทั้งสองเฟส

---

## แผนการทำ (สำหรับ session ที่ `@` issue นี้)
1. ตอบคำถามเปิดกับผู้ใช้ (ผ่าน AskQuestion ได้)
2. **Phase A:** เขียนเทสต์ mapping SARIF → ทำ script + job → อัปเดต `/guide` → verify
3. **Phase B:** เสนอ Mockup → ตัดสินแบบ → เขียนเทสต์ rules evaluator → worker → API → UI → `/settings` → verify ใน browser ทั้ง desktop และ ~375px
4. เมื่อจบทั้งสองเฟส: ย้ายไฟล์นี้ไป `done/`, อัปเดต README, ลบเนื้อใน `.cursor/tmp/`, แจ้งผู้ใช้กด New Chat
