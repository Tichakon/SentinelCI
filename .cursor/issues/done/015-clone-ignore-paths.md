# 015 — กำหนด "Ignore paths" ตอน clone เพื่อข้ามไฟล์/โฟลเดอร์ที่ checkout ไม่ได้ (เช่น ชื่อไฟล์ยาวเกิน 255 ไบต์)

## ที่มา
สแกน `IPS-INTER` ล้มตั้งแต่ขั้น clone (ก่อน pipeline เริ่ม) ด้วย error:

```
error: unable to create file IPS/Layouts/UserManual/BHQ_<ชื่อภาษาไทยยาว>.pdf: Filename too long
fatal: unable to checkout working tree
```

- ชื่อไฟล์ยาว **281 ไบต์** (อักษรไทย 3 ไบต์/ตัว) แต่ Linux จำกัดชื่อไฟล์ไม่เกิน **255 ไบต์** → `git checkout` ใน Job/Worker (Linux) สร้างไฟล์ไม่ได้ ทั้งที่บน Windows ปกติ
- ผู้ใช้ **แก้ชื่อไฟล์ใน Git ไม่ได้** (ไม่มีสิทธิ์ควบคุม repo) และแก้ที่ pipeline ไม่ได้เพราะ error เกิดก่อน pipeline เริ่ม
- ต้องการให้ SentinelCI กำหนด path ที่ "ไม่ต้องดึงลง workspace" ได้เอง

## ข้อเสนอ (แนวทางที่แนะนำ)
เพิ่มรายการ **Ignore paths** (รูปแบบ path แบบ gitignore ที่อิงจาก root ของ repo เช่น `IPS/Layouts/UserManual/`) แล้วให้ `safeGitClone` ([apps/worker/src/clone.ts](../../../apps/worker/src/clone.ts)) clone แบบ **sparse-checkout** ที่ข้าม path เหล่านั้น:

1. `git clone --depth 1 --no-recurse-submodules --no-checkout --branch <b> -- <url> <dir>` (เดิมมีอยู่แล้ว แค่เติม `--no-checkout`)
2. `git config core.sparseCheckout true` แล้วเขียน `.git/info/sparse-checkout` เป็นไฟล์ (ไม่ส่ง pattern ผ่าน argument เพื่อกัน argument injection) เนื้อหา:
   ```
   /*
   !/IPS/Layouts/UserManual/
   ```
3. `git checkout` — ไฟล์ใน path ที่ข้ามจะไม่ถูกเขียนลงดิสก์เลย จึงไม่ติด `Filename too long`
4. ถ้าไม่ได้ตั้ง Ignore paths → ใช้ flow เดิมทุกประการ (ไม่กระทบสแกนอื่น)

### ที่เก็บค่า (ต้องเลือก — ดูคำถามเปิด)
- **ระดับโปรเจกต์:** เพิ่มคอลัมน์ `projects.ignore_paths` (jsonb string[], nullable) แล้ว prefill ลงฟอร์ม `/scans/new` ให้อัตโนมัติ
- **ระดับสแกน:** เพิ่มคอลัมน์ `scans.ignore_paths` (jsonb, nullable) เพราะ Worker อ่านจากแถว scan; สแกนที่ไม่ผูกโปรเจกต์ก็ใส่ได้เอง
- (แนะนำทั้งสองอย่างคู่กัน: โปรเจกต์เก็บค่าตั้งต้น, สแกนเก็บค่าที่ใช้จริง เพื่อให้ผลสแกนย้อนหลังตรวจสอบได้ว่าข้ามอะไรไปบ้าง)

### การตรวจสอบ input (Security boundary ของ Worker — ต้อง TDD)
- ปฏิเสธ entry ที่มี `..`, ขึ้นต้นด้วย `/` แบบ absolute นอก root (หรือ normalize ให้เป็น relative), `\`, อักขระควบคุม/ขึ้นบรรทัดใหม่/NUL, ขึ้นต้นด้วย `#` หรือ `!`
- จำกัดจำนวน (เช่น ≤ 50 รายการ) และความยาว (≤ 300 ตัวอักษร) ต่อรายการ
- ห้ามผ่าน shell (ใช้ `execFile` ต่อไป) และไม่ใส่ค่าจากผู้ใช้เป็น argument ของ git โดยตรง
- ไม่แตะ Sandbox Policy ของ Job Container (การ clone เกิดฝั่ง Worker ก่อนสร้าง container)

## ข้อควรระวัง / สิ่งที่ต้องตรวจ
- **Ignore ≠ ปลอดภัยแล้ว:** ไฟล์ที่ข้ามจะไม่ถูกสแกนโดย Semgrep/Trivy/SonarQube — ควรแสดงใน log และหน้าผลสแกนว่า "ข้าม path: …"
- `gitleaks detect` อ่านจาก git objects ไม่ใช่แค่ไฟล์ใน working tree → path ที่ข้ามอาจยังถูก Gitleaks อ่านอยู่ (ต้องทดสอบจริงและระบุในคู่มือ)
- ไฟล์อื่นที่ชื่อยาวเกินนอก path ที่ข้ามยังทำให้ล้มเหมือนเดิม → ปรับข้อความ error ให้ชี้ว่าเป็นไฟล์ไหนและแนะนำให้เพิ่ม Ignore path
- `git` ใน image ของ worker ต้องรองรับ sparse-checkout แบบไฟล์ (ทุกเวอร์ชันที่ใช้ได้; ยืนยันตอนทำ)
- การเขียนอักษรไทยใน `.git/info/sparse-checkout` ต้องเป็น UTF-8 และต้องทดสอบว่าจับคู่ path ภาษาไทยได้จริง

## คำถามเปิด (ต้องให้ผู้ใช้ตอบก่อนเริ่ม)
1. เก็บค่าระดับ **โปรเจกต์ + สแกน** (แนะนำ) หรือระดับสแกนอย่างเดียว (ไม่ต้องแตะตาราง `projects`)?
2. ยอมให้เพิ่มคอลัมน์ nullable ใหม่ในฐานข้อมูลหรือไม่ (ต้อง `drizzle-kit push` และถามก่อนตามกติกา Schema)
3. รูปแบบที่ให้กรอกใน UI: ช่อง textarea 1 บรรทัดต่อ 1 path พอหรือไม่

## ขนาดงาน & การคาดการณ์เวลา
- **M** — แบ่งเป็น 1–2 sessions: (1) ฝั่ง Worker + validator + unit tests (TDD) + คอลัมน์ DB + API (2) ช่อง UI ใน `/scans/new` และหน้าโปรเจกต์ (ต้องทำให้ใช้ได้ที่ ~375px)
- **สิ่งที่อาจยืด:** รอผู้ใช้ตอบคำถามเปิดและอนุมัติแก้ schema, ต้องทดสอบ clone จริงกับ repo ที่มีไฟล์ชื่อภาษาไทยยาว, mockup ช่องกรอกใน UI (2–3 แบบตามกติกา), rebuild Docker image ของ api/worker/web

## เกณฑ์เสร็จ
- สแกน repo ที่มีไฟล์ชื่อยาวเกิน 255 ไบต์ผ่านขั้น clone ได้เมื่อใส่ Ignore path ครอบคลุมไฟล์นั้น และพฤติกรรมเดิมไม่เปลี่ยนเมื่อไม่ใส่
- Unit tests ของ validator (path traversal, อักขระต้องห้าม, ขีดจำกัด) และของการประกอบไฟล์ sparse-checkout ผ่าน; `npm test` + `npm run typecheck` 0 errors
- log และหน้าผลสแกนระบุ path ที่ถูกข้าม
- อัปเดต `apps/web/content/USER_GUIDE.md` (วิธีใช้ + ข้อจำกัดเรื่อง Gitleaks)
- ตรวจ UI จริงทั้ง desktop และ ~375px และสแกนทดสอบ 1 รอบกับ repo จริง
