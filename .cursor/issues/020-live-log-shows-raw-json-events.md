# 020 — Live Log บนหน้า `/scans/[id]` แสดงเป็น JSON ดิบแทนข้อความ log

## ที่มา
ผู้ใช้เปิดหน้าสแกนที่กำลังรัน แล้ว Live Log ขึ้นเป็น JSON ของ event ทั้งก้อนทุกบรรทัด เช่น

```
[sonarqube-scan] {"type":"log","scanId":"fe8e73c8-...","jobName":"sonarqube-scan","stream":"stdout","chunk":"11:00:23.096 INFO  186/471 files analyzed, current file: crmapps/views/vAccountFeeAmount.py\n","timestamp":"2026-12-15T11:00:23.101Z"}
```

ข้อมูลที่ส่งมาถูกต้อง แต่การแสดงผลผิด — ต้องเห็นเพียง `11:00:23.096 INFO  186/471 files analyzed, ...`

## สาเหตุ (ตรวจจากโค้ดแล้ว)
- worker ส่ง event ผ่าน Redis → SSE ในรูป `{ type: 'log', jobName, stream, chunk }` (+ `scanId`, `timestamp`) และ `{ type: 'status', status, ... }` สำหรับสถานะ
- หน้าเว็บ [apps/web/src/app/scans/[id]/page.tsx](../../apps/web/src/app/scans/[id]/page.tsx) (ส่วน `onMessage` ราว บรรทัด 214–227) อ่านข้อความจาก `parsed.line ?? parsed.message ?? raw` ซึ่ง **ไม่มีฟิลด์ `line`/`message` ใน event จริง** จึงตกไปใช้ `raw` = JSON ทั้งก้อน
- ผลข้างเคียง: event ชนิด `status` ก็ขึ้นเป็น JSON ดิบเช่นกัน; `chunk` มี `\n` ท้ายข้อความ และอาจมีหลายบรรทัดในก้อนเดียว
- ไม่ทราบว่าบั๊กนี้มีมาตั้งแต่เมื่อไหร่ (ยังไม่ได้ไล่ประวัติ git)
- ไฟล์ log ที่บันทึกไว้ต่อ job (แท็บ log หลังจบ) อ่านได้ปกติ ไม่ได้รับผลกระทบ

## ข้อเสนอ
1. แก้ตัวแปลง event ใน `onMessage`: ใช้ `parsed.chunk` เป็นข้อความ (แยกเป็นหลายบรรทัดถ้ามี `\n` กลางข้อความ, ตัดบรรทัดว่างท้ายสุด) ยังคงรองรับ `line`/`message` เดิมเป็นตัวสำรอง
2. event `type: 'status'` ให้แสดงเป็นข้อความอ่านง่าย เช่น `[status] failed` หรือซ่อนถ้าซ้ำกับป้ายสถานะที่มีอยู่แล้ว (ตัดสินใจตอนทำ)
3. แยกตัวแปลงเป็นฟังก์ชันบริสุทธิ์ (เช่น `formatLogEvent(raw)`) ที่เทสต์ได้ แล้วเพิ่ม unit test ด้วยตัวอย่างจริง (log, status, JSON ที่ไม่ใช่ event, ข้อความหลายบรรทัด) — งาน UI ไม่บังคับ TDD แต่ฟังก์ชันนี้เทสต์ง่ายและกันถอยหลัง
4. (ไม่บังคับ) บรรทัดความคืบหน้าถี่ ๆ ของ SonarQube (`N/M files analyzed, current file: ...`) มีจำนวนมากในสแกนยาว — พิจารณาย่อ/รวมให้เหลือบรรทัดล่าสุด หรือเลื่อนอัตโนมัติให้อ่านสะดวก (ถ้าทำให้ถามผู้ใช้ก่อนว่าต้องการหรือไม่ เพราะกระทบการดู log ดิบ)

## ขนาดงาน & การคาดการณ์เวลา
- **S** — เสร็จภายใน session เดียว (แก้ 1 ฟังก์ชัน + เทสต์ + rebuild web + ตรวจ)
- **สิ่งที่อาจยืด:** ต้องมีสแกนที่กำลังรันเพื่อตรวจ Live Log จริงใน browser (ทั้ง desktop และ ~375px), ข้อ 4 ต้องรอผู้ใช้ตัดสินใจ

## เกณฑ์เสร็จ
- ระหว่างสแกนจริง Live Log แสดงข้อความ log อ่านได้ (ไม่มี `{"type":"log"...}` ปรากฏ) และมี prefix `[ชื่อ job]` เหมือนเดิม
- event สถานะแสดงอ่านได้ ไม่เป็น JSON ดิบ
- unit test ของ `formatLogEvent` ผ่าน; `npm test` + `npm run typecheck` 0 errors
- rebuild web แล้วตรวจ HTTP + browser จริงทั้ง desktop และ ~375px ไม่มี runtime error
- อัปเดต `apps/web/content/USER_GUIDE.md` ถ้ามีกล่าวถึง Live Log
