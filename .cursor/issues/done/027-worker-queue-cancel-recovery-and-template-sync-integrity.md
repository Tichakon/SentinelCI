# 027 — แก้บั๊กเสถียรภาพ Data Integrity, Queue/Worker Lifecycle และ SSE Leak

**ขนาด:** M (1–2 sessions)
**สถานะ:** เปิด — **P1 Reliability**

## ปัญหา
1. **`POST /api/template-sources/:id/sync` ลบแล้ว Insert ใหม่ (ไม่มี Transaction)** (`apps/api/src/routes/templates.ts:263-281`) — เปลี่ยน UUID ของทุก template ทำให้ `projects.default_template_id` และ `scans.template_id` ที่รอคิวถูก `ON DELETE SET NULL` ล้างเป็น `NULL` หมด (และ Editor ที่เปิดค้างอยู่กด Save แล้วได้ 404)
2. **Cancel Active Scan ไม่ฆ่า Container + Worker เขียนทับ `cancelled`** (`apps/api/src/services/queue.ts:48-65`, `apps/worker/src/index.ts:533-768`) — ลบได้เฉพาะ job ที่ `waiting`, ถ้ารันอยู่แล้ว container ไม่ถูกหยุดและ worker เขียนทับสถานะกลับเป็น `completed`/`failed`
3. **Worker Restart/Stalled ทำให้ Scan ค้าง `running` ถาวร + `scan_jobs` ซ้ำ** (`apps/worker/src/index.ts:506-521,852-913`)
4. **Circular Symlink ใน Repo ทำ Worker OOM Crash** (`apps/worker/src/artifacts.ts:159-175`) — ขาด `visitedDirs` กัน recursion วนลูป
5. **SSE Redis Subscriber + `setInterval` Leak** (`apps/api/src/routes/scans.ts:291-331`, `apps/api/src/services/queue.ts:66-90`) — ลงทะเบียน `close` หลัง `await` และไม่มี `error` handler บน ioredis subscriber
6. **บั๊กย่อยอื่นใน Worker/API:**
   - `sanitizeFileSegment` ของ Worker กับ API ไม่ตรงกัน (`+` vs ไม่มี `+`) ทำให้เปิดดู log ของ job ที่มีอักขระพิเศษไม่ได้
   - `after_script` ใน `runner.ts:94-103` ทำให้ `set -e` หยุดทำงานใน POSIX `sh`
   - `engagement-report.ts:95-115` พัง HTTP 502 เมื่อ credential ใช้คีย์ `DEFECTDOJO_API_TOKEN` และ `/api/v2/tests/` ไม่ได้ paginate เกิน 100 tests
   - `scanFindings` insert รวดเดียวพังเมื่อเกิน 8,191 รายการ (ชนลิมิต parameter ของ PostgreSQL)

## เป้าหมาย
- แก้ทุกจุดข้างต้นพร้อมเพิ่มเทสต์แบบ TDD (`projects`, `templates`, `scans`, `worker`, `artifacts`, `runner`)

## เกณฑ์ยอมรับ (Acceptance)
- [ ] `POST /api/template-sources/:id/sync` ทำ upsert ภายใน `db.transaction` โดยคง UUID เดิมของ template ที่ path/name เดิม
- [ ] Cancel active scan หยุด container และไม่เขียนทับสถานะ `cancelled` + เพิ่ม startup recovery สำหรับ stale `running` scans
- [ ] กัน circular symlink ใน `artifacts.ts` + แบ่ง batch insert `scanFindings`
- [ ] แก้ SSE cleanup race condition, `sanitizeFileSegment`, `after_script` `set -e`, และ `engagement-report` token/pagination
- [ ] `npm test`, `npm run typecheck` ผ่าน + rebuild Docker (`api`, `worker`) + verify จริง
