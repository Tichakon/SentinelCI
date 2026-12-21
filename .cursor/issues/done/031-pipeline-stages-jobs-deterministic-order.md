# 031 — เรียงลำดับ Pipeline Stages & Jobs ในหน้า Scan ให้คงที่ตามลำดับ Pipeline จริง

## ที่มา
ปัจจุบันส่วน **Pipeline Stages & Jobs** บนหน้า `/scans/[id]` (`apps/web/src/app/scans/[id]/page.tsx`) แสดงรายการ job เป็น grid ตามลำดับที่ API คืนมาโดยตรง ซึ่งฝั่ง API (`GET /api/scans/:id` ใน `apps/api/src/routes/scans.ts`) ดึง `scan_jobs` ด้วย `db.select().from(scanJobs).where(...)` โดยไม่มี `orderBy` และตาราง `scan_jobs` (`packages/db/src/schema.ts`) ใช้ `id` เป็น UUID สุ่มโดยไม่ได้เก็บลำดับไว้

ผลคือเมื่อ Worker อัปเดตสถานะของแต่ละ job ระหว่างการสแกน (`pending` → `running` → `success`/`failed`) PostgreSQL อาจคืนแถวสลับตำแหน่งกัน ทำให้การ์ดบนหน้าเว็บกระโดดไปมาและไล่ดูลำดับ Stage ของ pipeline ได้ยาก

หมายเหตุ: **ไม่ต้องแก้ไฟล์ `.gitlab-ci.yml`** ของโปรเจกต์ใด ๆ เพราะ `packages/pipeline-core` และ `resetScanJobsForRun` ใน `apps/worker/src/lifecycle.ts` เรียง `orderedJobs` ตามลำดับ `stages:` ใน `.gitlab-ci.yml` ให้อยู่แล้วตั้งแต่ก่อนรัน

---

## ขอบเขตงาน (Scope)

### 1. Database Schema (`packages/db/src/schema.ts`)
- เพิ่มคอลัมน์ `jobOrder: integer('job_order').notNull().default(0)` ในตาราง `scan_jobs`
- หมายเหตุ: มีการแก้ schema (`drizzle-kit push --force`) — ตามกฎ `AGENTS.md` ให้ยืนยันกับผู้ใช้ก่อน push schema (คอลัมน์ใหม่มี `default(0)` จึงเข้ากันได้กับแถวเก่าทั้งหมดโดยไม่เสียข้อมูล)

### 2. Worker (`apps/worker/src/lifecycle.ts`)
- อัปเดต `resetScanJobsForRun` ให้บันทึก `jobOrder: index` (`0, 1, 2, ...`) ตามลำดับของ `orderedJobs` ที่ parser จัดเรียงตาม `stages:` มาให้แล้ว
- เพิ่ม/อัปเดต unit test ใน `apps/worker/src/lifecycle.test.ts` ยืนยันว่าแต่ละ job ได้รับ `jobOrder` ตรงตามลำดับ `orderedJobs`

### 3. API (`apps/api/src/routes/scans.ts`)
- ใน `GET /api/scans/:id` เพิ่ม `.orderBy(asc(scanJobs.jobOrder), asc(scanJobs.stage), asc(scanJobs.jobName))`
  - ผลสแกนใหม่จะได้ลำดับตรงตาม `stages:` ใน `.gitlab-ci.yml` และไม่กระโดดเมื่อสถานะเปลี่ยน
  - ผลสแกนเก่าก่อนเพิ่มคอลัมน์ (`jobOrder = 0` ทั้งหมด) จะ fallback เรียงแบบคงที่ด้วย `(stage, jobName)` ไม่สลับไปมาเช่นกัน
- เพิ่ม unit test ใน `apps/api/src/routes/scans.test.ts` ยืนยันว่า API คืน `jobs` ตามลำดับคงที่ (และคงลำดับเดิมหลังสถานะ job เปลี่ยน)

### 4. Web UI (`apps/web/src/app/scans/[id]/page.tsx`)
- แสดงการ์ด **Pipeline Stages & Jobs** ตามลำดับจาก API โดยคงลำดับนิ่งตลอดการรัน (รวมถึงตอนรับ SSE `job_status` / รีเฟรชสถานะ)
- **แนวทาง UI ที่เลือกแล้ว: เส้นเชื่อมระหว่าง Stage (แบบ Pipeline ของ GitLab)**
  - จัดกลุ่มการ์ดตาม `stage` ตามลำดับที่ปรากฏใน `jobs` (เช่น `sast` → `sca` → `secrets` → `scan` → `report`)
  - วางคอลัมน์ Stage จากซ้ายไปขวาพร้อมเส้น/ลูกศรเชื่อมระหว่าง Stage บน desktop และเรียงเป็นแนวตั้งพร้อมเส้นเชื่อมบนลงล่างบน `~375px`
  - แสดงป้ายสรุปสถานะของแต่ละ Stage (เช่น `running` / `success` / `failed`)
  - **ไม่วาดเส้นระหว่าง job ตาม `needs:`** ในงานนี้ เพราะ Worker ยังรันตามลำดับ Stage อยู่ (ดูทางเลือก DAG เป็น issue แยกในอนาคต)
  - ทำ mockup 2–3 แบบให้ผู้ใช้เลือกก่อน implement ตามกฎ `AGENTS.md`

### 5. คู่มือผู้ใช้ (`apps/web/content/USER_GUIDE.md`)
- อัปเดตหัวข้อ **5.1 Pipeline Stages & Live Logs** ให้อธิบายการแสดงลำดับ Stage & Jobs ให้ตรงกับ UI ที่ทำจริง

---

## ขนาดงาน & การคาดการณ์เวลา
- **ขนาด:** **S**
- **คาดการณ์เวลา:** เสร็จภายใน **1 session** + รอผู้ใช้ตรวจรับ
- **สิ่งที่อาจทำให้ยืด:**
  - รอผู้ใช้เลือกแนวทาง UI / mockup (แบบ A vs แบบ B จัดกลุ่มตาม Stage)
  - รออนุมัติก่อนแก้ schema DB (`scan_jobs.job_order`) และ rebuild Docker containers (`api`, `worker`, `web`)

---

## เกณฑ์เสร็จ (Acceptance Criteria)
1. ตาราง `scan_jobs` มีคอลัมน์ `job_order` (`default 0`) และ push schema ผ่านบน Docker โดยไม่กระทบข้อมูลสแกนเดิม
2. Worker บันทึก `job_order` เรียง `0, 1, 2, ...` ตามลำดับ `orderedJobs` จาก `.gitlab-ci.yml`
3. `GET /api/scans/:id` คืน `jobs` เรียงตาม `jobOrder` (fallback `stage`, `jobName`) และลำดับไม่สลับเมื่ออัปเดตสถานะ job
4. หน้า `/scans/[id]` แสดง Pipeline Stages & Jobs ตามลำดับคงที่ทั้งตอนกำลังรันและหลังรันจบ ใช้งานได้ดีทั้งบน desktop และ `~375px` (ตรวจด้วยเบราว์เซอร์จริง)
5. `npm test` และ `npm run typecheck` ผ่าน 0 errors, rebuild `api` / `worker` / `web` แล้วตรวจ HTTP จริงผ่าน
6. อัปเดต `apps/web/content/USER_GUIDE.md` เรียบร้อย
