# 021 — แสดง Artifacts ทันทีเมื่อแต่ละ Job เสร็จ (Incremental Artifacts)

## ปัญหา / ความต้องการ
ปัจจุบันระหว่างการสแกนที่มีหลาย job (เช่น Semgrep, Trivy, Gitleaks, SonarQube) ผู้ใช้ต้องรอให้ **ทุก job ใน pipeline ทำงานเสร็จทั้งหมดก่อน** แท็บ **Artifacts** บนหน้า `/scans/[id]` จึงจะแสดงไฟล์ขึ้นมาทีเดียว ทำให้ระหว่างรอ job ที่ใช้เวลานาน (เช่น Trivy หรือ SonarQube) ยังเปิดดูหรือดาวน์โหลดรายงานของ job ที่เสร็จไปแล้วไม่ได้

## สาเหตุในโค้ดปัจจุบัน
1. **ฝั่ง Worker (`apps/worker/src/index.ts`)**
   - ระหว่างวนรันแต่ละ job มีแค่สะสม `allArtifactPaths.push(...parsedJob.artifactsPaths)` ไว้ในหน่วยความจำ แล้วค่อยเรียก `extractSafeArtifacts(...)` ครั้งเดียวหลัง loop ของทุก job จบลง
2. **ฝั่ง Web UI (`apps/web/src/app/scans/[id]/page.tsx`)**
   - `useEffect` ที่เรียก `api.listScanArtifacts(scanId)` ผูก dependency ไว้แค่ `[scanId, scanStatus]` ซึ่งระหว่างสแกน `scanStatus` จะเป็น `running` ตลอด จึงไม่โหลดรายการ artifacts ใหม่จนกว่าสถานะทั้ง scan จะเปลี่ยนเป็น `completed` / `failed`
   - ข้อความ empty state ยังระบุว่า *"และสแกนจบแล้ว"*

## แนวทางที่วางไว้
1. **Worker (`apps/worker/src/index.ts` + `apps/worker/src/artifacts.ts`)**
   - หลังแต่ละ job ทำงานจบ หาก `parsedJob.artifactsPaths.length > 0` ให้เรียก `extractSafeArtifacts` เฉพาะ path ของ job นั้นลง `scanArtifactsDir` ทันที (ระวังกรณี path ซ้ำข้าม job / นับ total bytes สะสมไม่ให้เกิน limit รวมของ scan และไม่ให้ทำลายการสร้าง summary/DefectDojo manifest ตอนจบ pipeline)
   - หลัง extract สำเร็จ อาจส่ง SSE event (เช่น `artifacts_updated` หรือใช้คู่กับ `job_status`) เพื่อให้หน้าเว็บรู้ทันที
   - ใช้การเขียนไฟล์แบบปลอดภัย/atomic (หรือ copy ลงไฟล์ชั่วคราวแล้ว rename) เพื่อไม่ให้ผู้ใช้ดาวน์โหลดไฟล์ที่ยังคัดลอกไม่เสร็จ
2. **Web UI (`apps/web/src/app/scans/[id]/page.tsx`)**
   - โหลด `api.listScanArtifacts(scanId)` ใหม่เมื่อมี job จบเพิ่ม (ตรวจจากจำนวน job ที่สถานะจบแล้วเปลี่ยนไปใน `scan.jobs` หรือรับ SSE event) และ/หรือเมื่อผู้ใช้สลับมาแท็บ Artifacts ระหว่างที่สแกนยัง `running`
   - ปรับข้อความ empty state ระหว่าง `running` ให้สื่อชัดว่า artifacts จะทยอยขึ้นตามแต่ละ job ที่เสร็จ
3. **ทดสอบ & คู่มือ**
   - เพิ่ม unit test ฝั่ง worker สำหรับการ extract แบบทีละ job (เช็ค deduplication, size limit สะสม, และ summary/DefectDojo ตอนจบยังครบเหมือนเดิม)
   - อัปเดต `apps/web/content/USER_GUIDE.md` ให้ตรงกับพฤติกรรมใหม่

## การตัดสินใจ (ยืนยันกับผู้ใช้แล้ว)
- **ช่วงเวลา:** ขึ้น Artifacts ของแต่ละ job ทันทีที่ job นั้นจบ (ไม่ต้องรอ job อื่นใน pipeline) โดยต้องแก้ทั้ง Worker และหน้าเว็บ
- **การแสดงผล:** รวมเป็นตารางเดียวเรียงตามที่ทยอยขึ้น (ไม่จัดกลุ่มตาม job)

## ขอบเขต & ขนาดงาน
- **ขนาด:** **S**
- **คาดการณ์เวลา:** เสร็จภายใน session เดียว + รอผู้ใช้ตรวจรับ
- **สิ่งที่อาจทำให้ยืด:** ต้องเทสต์กับ pipeline ที่มีหลาย job จริงใน Docker เพื่อดูว่าการ extract ระหว่างรันไม่ชนกับ job ถัดไปที่ใช้ workspace เดียวกัน และ DefectDojo sync ตอนจบยังได้ไฟล์ครบทุกตัว
