# 017 — ตัวเก็บกวาดดิสก์: workspace ที่ค้าง และอายุของ artifacts / image เก่า

## ที่มา
ตอนวางแผน deploy ขึ้น server พบว่า SentinelCI ไม่มีกลไกเก็บกวาดพื้นที่ดิสก์ในระยะยาว

- **workspace ที่ค้าง:** worker ลบโฟลเดอร์ `scanner-ws-<scanId>-xxxx` ใน `finally` ของงานสแกน ([apps/worker/src/index.ts](../../apps/worker/src/index.ts) ราว บรรทัด 741–750) แต่ถ้า worker ถูกปิด/ล้ม/restart **กลางสแกน** โค้ด `finally` ไม่ทำงาน โฟลเดอร์ (ที่เคยวัดได้ราว **460 MB** ต่อสแกนของ repo ใหญ่) จะค้างถาวร และไม่มีตัวกวาดตอน worker เริ่มระบบ — การลบเองเป็นแบบ best-effort (`.catch(() => {})`) ด้วย
- **artifacts:** รายงานของทุกสแกนใต้ `artifacts/<scanId>/` (ไฟล์ SonarQube JSON เดียวบางโปรเจกต์ใหญ่หลาย MB) ไม่มีการกำหนดอายุหรือลบทิ้ง
- **image:** image ของเครื่องมือสแกน (Semgrep, Trivy, Gitleaks, sonar-scanner, dotnet sdk ฯลฯ) สะสมรวมประมาณ **4–5 GB** (ยังไม่นับ SDK ที่เพิ่ม) และไม่มีการล้าง image เก่าเมื่ออัปเดตเวอร์ชัน

## หลักฐานจากเครื่องจริง (วัดเมื่อ 2026-12-22, ไม่มีสแกนรันอยู่)
- `/app/workspaces` (volume `scanner_workspaces`) ค้างอยู่ **914.5 MB** ใน 1 โฟลเดอร์ ทั้งที่ไม่มีงานรันอยู่ → ยืนยันว่าเป็น workspace กำพร้าจริง (ข้อ 1 ด้านล่าง)
- `/app/artifacts` **12.7 MB** (32 รายการสแกน) และ `/tmp` ใน worker **2.8 MB**
- `docker system df`: Images **78.91 GB** (reclaimable **48.11 GB**), Build Cache **47.35 GB** (reclaimable **20.52 GB**), Local Volumes **25.99 GB** (reclaimable 2.03 GB), Containers 936.7 MB (reclaimable 464 MB)
- ตัวเลข image "4–5 GB" ด้านบนประเมินต่ำไปมาก ปัจจุบัน image + build cache ที่ไม่ได้ใช้รวมกันราว **68 GB** จึงควรให้ข้อ 3 (prune) มีน้ำหนักกว่าที่คิดไว้

## ข้อเสนอ
1. **กวาด workspace กำพร้าตอน worker เริ่มระบบ + ตามรอบ:** ลบโฟลเดอร์ `scanner-ws-*` ที่เก่ากว่าเกณฑ์ (เช่น 6 ชม.) **และ** scan ของโฟลเดอร์นั้นไม่ได้อยู่สถานะ `running`/`queued` (ตรวจจาก DB) — ต้องไม่ไปลบงานที่กำลังรันอยู่
2. **Retention ของ artifacts:** ตัวแปร env เช่น `ARTIFACT_RETENTION_DAYS` (ค่าเริ่มต้นต้องตัดสินใจ; ค่าว่าง/0 = ไม่ลบ เพื่อไม่เปลี่ยนพฤติกรรมเดิมโดยไม่ตั้งใจ) ลบ `artifacts/<scanId>/` ที่เก่ากว่าเกณฑ์ และ **ไม่ลบ** ผลสแกนล่าสุดที่สำเร็จของแต่ละโปรเจกต์ (Dashboard ยึดผลล่าสุดตาม issue 006) แล้วทำให้หน้า Artifacts รับมือกรณีไฟล์ถูกลบ (แสดงข้อความ "ถูกลบตามนโยบายเก็บข้อมูล" แทน error)
3. **Image เก่า:** ปัจจุบัน `docker-proxy` ไม่ได้เปิดสิทธิ์ที่ใช้ prune (`IMAGES`/`POST` จำกัด) — **อย่าเปิดสิทธิ์เพิ่มโดยไม่ถามผู้ใช้** ทางเลือกคือเขียนคำสั่ง `docker image prune` ให้ผู้ดูแล server ตั้ง cron เองใน `docs/DEPLOYMENT.md` (ไม่แตะสิทธิ์ proxy)
4. บันทึก log จำนวนที่กวาด/ขนาดที่คืนได้ เพื่อให้ผู้ดูแลตรวจสอบได้

## คำถามเปิด (ต้องให้ผู้ใช้ตอบก่อนเริ่ม)
1. ค่าเริ่มต้นของอายุ artifacts ควรเป็นกี่วัน (หรือไม่ลบจนกว่าจะตั้งค่า)?
2. ยอมให้ข้อ 3 เป็นเอกสารให้ผู้ดูแลตั้ง cron เอง (ไม่แตะสิทธิ์ docker-proxy) ใช่หรือไม่?
3. ต้องการให้ปรับค่าได้ในหน้า `/settings` หรือ env พอ?

## ขนาดงาน & การคาดการณ์เวลา
- **S–M** — ข้อ 1 ทำได้ใน session เดียว (S); ข้อ 2 + UI ที่รับมือไฟล์ที่ถูกลบ เพิ่มเป็น M (อาจแบ่ง 2 sessions)
- **สิ่งที่อาจยืด:** รอคำตอบคำถามเปิด, ต้องทดสอบกวาด workspace กับกรณี worker ถูก kill กลางสแกน, ถ้าอยากตั้งค่าในหน้า `/settings` ต้องเพิ่มฟิลด์ policy
- **กติกา:** เป็นลอจิกลบไฟล์ใน `apps/worker` (security boundary: ห้ามลบนอก root ของ workspaces/artifacts, กัน path traversal/symlink) → **TDD**

## เกณฑ์เสร็จ
- เทสต์ยืนยัน: ลบเฉพาะ `scanner-ws-*` ที่กำพร้าและเก่ากว่าเกณฑ์, ไม่แตะงานที่ `running`/`queued`, ไม่ลบนอก root (รวมกรณี symlink)
- จำลอง worker ถูก kill กลางสแกน แล้ว restart: โฟลเดอร์ค้างถูกกวาด
- retention ของ artifacts ทำงานตามที่ตั้ง และหน้าผลสแกนไม่พังเมื่อไฟล์หาย
- อัปเดต `docs/DEPLOYMENT.md` (ตัวแปรใหม่ + คำแนะนำ prune image) และ `apps/web/content/USER_GUIDE.md` ถ้ามีผลต่อผู้ใช้
- `npm test` + `npm run typecheck` 0 errors, rebuild worker, ตรวจ HTTP/สแกนจริง 1 รอบ
