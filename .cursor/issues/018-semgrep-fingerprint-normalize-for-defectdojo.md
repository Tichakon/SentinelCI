# 018 — ผล Semgrep ใน DefectDojo ผิด เพราะ `fingerprint` ซ้ำเป็น `requires login` — ปรับค่าฝั่ง worker ก่อนส่ง

## ที่มา
สแกน repo `InsuranceWebportal` (โปรเจกต์ที่ใช้ Semgrep `--config=auto` โดยไม่ล็อกอิน) ได้ผล Semgrep 310 รายการ แต่ **ทุกรายการ** มี `extra.fingerprint = "requires login"` (Semgrep ไม่ใส่ค่าจริงเมื่อไม่ได้ login) ผลที่เห็นใน DefectDojo คือ **Active 1 / Mitigated 280** ซึ่งผิด — ตามที่วิเคราะห์ไว้ DefectDojo ใช้ fingerprint เป็นตัวระบุ finding (`unique_id_from_tool`) เมื่อทุกข้อซ้ำกันจึงถูกยุบ/ปิดผิด (กลไกนี้ต้องยืนยันซ้ำกับ DefectDojo 2.33.7 ตอนทำ)

ตอนนี้แก้ได้เฉพาะโดยให้แต่ละทีมใส่สคริปต์ python ใน pipeline (สร้าง fingerprint เอง) ซึ่งซ้ำซ้อนและพลาดง่าย ควรแก้ที่ต้นทางครั้งเดียว

## ข้อเสนอ
ใน worker ([apps/worker/src/artifacts.ts](../../apps/worker/src/artifacts.ts) + [packages/report-summary/src/detector.ts](../../packages/report-summary/src/detector.ts)) ก่อนส่ง Semgrep JSON เข้า DefectDojo:

1. ถ้า `fingerprint` ขาด/เป็น `requires login`/ซ้ำกันทั้งไฟล์ ให้สร้างค่าใหม่แบบกำหนดแน่นอน เช่น `sha256(check_id | path | start.line | start.col)`
2. **ไม่แก้ไฟล์ต้นฉบับ** ที่ผู้ใช้ดาวน์โหลด — สร้างไฟล์สำหรับส่งเข้า DefectDojo แยกต่างหากข้างไฟล์เดิม (แนวเดียวกับ `*.dojo-generic.json` ของ SonarQube ใน issue 007) และส่งไฟล์นั้นด้วย scan type `Semgrep JSON Report`
3. ถ้า pipeline ของผู้ใช้ใส่ fingerprint จริงมาแล้ว (ไม่ซ้ำ/ไม่ใช่ `requires login`) ให้ใช้ค่านั้นตามเดิม ไม่เขียนทับ

## ข้อจำกัดที่ต้องบันทึกไว้
- fingerprint ที่อิงเลขบรรทัดจะเปลี่ยนเมื่อโค้ดเลื่อนบรรทัด ทำให้ finding เดิมถูกนับเป็นข้อใหม่ (และข้อเก่าถูกปิด) — ใช้เนื้อโค้ดแบบ hash ไม่ได้เพราะ `extra.lines` ก็ถูกซ่อนเป็น `requires login` เช่นกันเมื่อไม่ login
- ผลเก่าที่ค้างเป็น Mitigated ใน DefectDojo จะไม่ถูกแก้ย้อนหลังอัตโนมัติ

## ขนาดงาน & การคาดการณ์เวลา
- **S** — เสร็จภายใน session เดียว + รอตรวจรับกับ DefectDojo จริง
- **สิ่งที่อาจยืด:** ต้องมีสแกน Semgrep จริงที่ไม่ล็อกอินไว้ทดสอบ E2E กับ DefectDojo 2.33.7, ต้องเลือกสูตร fingerprint ที่ผู้ใช้ยอมรับ
- **กติกา:** เป็น parser ใน `packages/report-summary` + `apps/worker` → **TDD** (เทสต์ fingerprint ซ้ำ → ต้องได้ค่าไม่ซ้ำ, ค่าจริง → ไม่ถูกเขียนทับ, ไฟล์ต้นฉบับไม่ถูกแก้)

## เกณฑ์เสร็จ
- เทสต์ผ่านครบตามกรณีข้างต้น; `npm test` + `npm run typecheck` 0 errors
- สแกนซ้ำ repo เดิมสองครั้งโดยไม่แก้โค้ด: ใน DefectDojo จำนวน Active สอดคล้องกับจำนวนผลใน `semgrep.json` และไม่มี Mitigated ผิดปกติ
- อัปเดต `apps/web/content/USER_GUIDE.md` (ไม่ต้องใส่สคริปต์ fingerprint ใน pipeline อีก)
