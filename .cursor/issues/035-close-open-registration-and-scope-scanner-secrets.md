# 035 — P0 Security: ปิดการสมัครอิสระ + จำกัด `scanner_secret` ไม่ให้รั่วข้ามผู้ใช้

## ที่มา / ปัญหา
พบจากการรีวิวโค้ดทั้งโปรเจกต์ (2026-12-27) — **สรุปจากการอ่านโค้ด ยังไม่ได้ทดลองโจมตีจริง** สามจุดนี้ต่อกันเป็นช่องโหว่:

1. **ใครก็สมัครได้:** `POST /api/auth/register` ใน [auth.ts](../../apps/api/src/routes/auth.ts) ไม่มีเงื่อนไข ผู้ใช้ใหม่ได้ role `member` และสั่งสแกนได้ทันที
2. **secret ของทุกคนเข้าทุก job:** `loadResolvedSecrets()` ใน [index.ts](../../apps/worker/src/index.ts) ดึง credential ทุกแถวโดยไม่กรองเจ้าของ แล้วฉีด `scanner_secret` ทั้งหมดเป็น env
3. **ผู้ใช้เขียนคำสั่งใน job เองได้:** ถ้าไม่เลือก template ระบบใช้ `.gitlab-ci.yml` จาก repo ของผู้ใช้

`maskSecrets()` ปิดเฉพาะค่าตรงตัวและแบบ URL-encoded ค่าที่แปลงรูปแล้ว (เช่น base64) จะหลุดใน log และไฟล์ artifact ไม่ผ่านการปิดบัง
ดังนั้น **การปิดบังไม่ใช่ขอบเขตความปลอดภัย** ต้องแก้ที่การไม่ฉีด secret ตั้งแต่แรก

## ความสัมพันธ์กับ issue 013
- issue นี้ทำ **การจำกัดขอบเขต secret** (ข้อ 3–4 ของ [013](./013-scanner-secret-key-collision-and-scoping.md)) และยกระดับเป็น P0
- 013 คงเหลือเรื่อง key ซ้ำทับกันและลำดับไม่แน่นอน (ข้อ 1–2)

## ขอบเขต
### Phase A — อุดช่องรั่ว (ไม่แก้ schema)
**การสมัคร**
- เพิ่ม env `ALLOW_REGISTRATION` ค่าเริ่มต้น `false`; เมื่อปิดอยู่ `POST /api/auth/register` ตอบ `403`
- ยกเว้นกรณีระบบยังไม่มีผู้ใช้เลย: สมัครคนแรกเป็น `admin` ได้ตามเดิม และต้องกันคำขอพร้อมกันไม่ให้ได้ admin สองคน (ปัจจุบันนับแล้วค่อย insert แยกกัน)
- ให้ admin สร้างบัญชี member ได้ (endpoint ที่ใช้ `requireAdmin` + ฟอร์มใน `/settings`)
- หน้า `/settings` ซ่อนแท็บสมัครเมื่อปิดรับสมัคร โดยอ่านสถานะจาก endpoint สาธารณะที่คืนเฉพาะ `registrationOpen`

**secret**
- ฉีด `scanner_secret` เฉพาะที่ `credentials.created_by` ตรงกับ `scans.created_by`; ถ้าฝั่งใดเป็น `null` ห้ามฉีด
- แยกฟังก์ชันเลือก secret ออกจาก `index.ts` ให้ทดสอบได้ และกรองที่ query ไม่ถอดรหัสแถวที่ไม่ได้ใช้
- ไม่ฉีด credential ที่ผูกเป็น token ของ DefectDojo (`defectdojoConfig.credentialId`) เข้า job เพราะ worker เป็นผู้ส่งผลเอง แต่ยังต้องปิดบังค่านี้ในข้อความ error

### Phase B — ผูก secret กับโปรเจกต์ (แก้ schema — ต้องขออนุมัติก่อน)
- เลือกได้ว่าโปรเจกต์ใดใช้ `scanner_secret` ตัวใด และฉีดเฉพาะตัวที่ผูกไว้
- รองรับ secret ที่ admin แชร์ให้ member ใช้ ตามคำตอบของคำถามเปิดข้อ 1

## ข้อสรุปแล้ว (2026-12-27)
member ใส่ `SONAR_TOKEN` ของตัวเอง, admin ตั้งรหัสผ่านแรกให้ และเพิ่มงานเปลี่ยนรหัสผ่าน/ลบบัญชีเข้า Phase A (ทางเลือกเดิมเก็บไว้ด้านล่างเพื่ออ้างอิง)

## คำถามเปิด (ตอบแล้ว)
1. **member ต้องใช้ `SONAR_TOKEN` ของ admin หรือไม่?** หลัง Phase A สแกนของ member จะไม่ได้รับ secret ของ admin งาน SonarQube ของ member จะล้มจนกว่าจะเพิ่ม token ของตัวเอง
   - ทางเลือก ก (แนะนำใน Phase A): ให้แต่ละคนใส่ token เอง
   - ทางเลือก ข: แชร์ได้เฉพาะสแกนที่ใช้ template ของ admin — ต้องตรวจ `include: local` ก่อน เพราะไฟล์จาก repo อาจแทรกคำสั่งเข้า template ได้
2. ให้ admin ตั้งรหัสผ่านแรกให้ member หรือใช้ลิงก์เชิญ? (แนะนำแบบแรกใน Phase A เพราะไม่ต้องแก้ schema)

## ขนาดงาน & การคาดการณ์เวลา
- **รวม: L** แบ่ง 2 sessions
  - **Phase A: M** — เสร็จภายใน session เดียว + รอตรวจรับ
  - **Phase B: M–L** — 1 session
- **สิ่งที่อาจยืด:** รอคำตอบคำถามเปิด, รอเลือก mockup ของฟอร์มจัดการผู้ใช้, รออนุมัติ schema ใน Phase B, rebuild `api`/`worker`/`web`

## ข้อควรระวัง
- เป็น security boundary → **TDD: เขียนเทสต์ที่ fail ก่อน**
- ห้าม print/log ค่า secret และห้ามลดระดับ Sandbox ของ Job Container
- การปิดสมัครไม่กระทบบัญชีเดิม ควรให้ผู้ใช้ตรวจรายชื่อบัญชีก่อน deploy และ rotate `scanner_secret` ถ้าพบบัญชีที่ไม่รู้จัก

## นอกขอบเขต
JWT ไม่หมดอายุ, rate limit ของ login, ค่า `JWT_SECRET`/`VAULT_MASTER_KEY` เริ่มต้น และการปิดบังค่าที่คร่อม chunk — แยกเป็น issue อื่น

## สถานะ Phase A และรายการเอาขึ้น (อ่านก่อน push)
**Branch ในเครื่อง:** `fix/035-registration-and-secret-scope` — ห้าม push issue นี้แยกจากโค้ด เพราะ repo เป็นสาธารณะ

ดูว่ามี commit ใดรอเอาขึ้น: `git log --oneline origin/main..fix/035-registration-and-secret-scope`

**เสร็จแล้ว (ฝั่ง API/worker)**
- [x] worker ฉีด `scanner_secret` เฉพาะของเจ้าของสแกน (`apps/worker/src/scan-secrets.ts`)
- [x] ปิดการสมัคร + กัน admin ซ้ำ, `GET /api/auth/registration`, `ALLOW_REGISTRATION`
- [x] `GET/POST/DELETE /api/users`, `POST /api/auth/change-password`, `POST /api/credentials/:id/claim`
- [x] ตรวจ token กับฐานข้อมูลทุกคำขอ (ลบบัญชี/เปลี่ยนรหัสแล้ว token เดิมใช้ไม่ได้)
- [x] ทดสอบจริงใน Docker แยก: สแกนพร้อมกัน 3 บัญชีด้วย secret ปลอม

**เสร็จแล้ว (หน้าเว็บ — แบบ A)**
- [x] การ์ดจัดการผู้ใช้, เปลี่ยนรหัสผ่าน, ซ่อนแท็บสมัคร, ปุ่มรับเป็นเจ้าของ credential
- [x] ตรวจ browser desktop และ ~375px, `npm test` + `npm run typecheck` ผ่าน
- [x] ส่งผลเข้า DefectDojo **จำลอง** ด้วย token ถูกต้อง และ token ไม่เข้า job
- [x] `USER_GUIDE.md` และ `CHANGELOG.md`

**เหลือก่อน push**
- [x] ทดสอบสแกน + ส่งผลเข้า DefectDojo และ SonarQube **ตัวจริง** หลัง rebuild ระบบหลัก (2026-12-27: สแกนด้วยบัญชี admin ผ่าน 6/6 job, DefectDojo รับครบ 4 รายงาน, SonarQube ประมวลผลสำเร็จ)
- [ ] `git fetch` แล้วรวม `origin/main` ล่าสุดก่อน merge

**ตอนเอาขึ้นเครื่องจริง**
1. ตรวจรายชื่อบัญชีและสำรองฐานข้อมูล (ไม่มีการแก้ schema)
2. `docker compose up -d --build api worker web` — ต้องขึ้นทั้งสามตัวพร้อมกัน
3. ทุกคนต้องเข้าสู่ระบบใหม่หนึ่งครั้งด้วยรหัสผ่านเดิม
4. admin รับเป็นเจ้าของ `scanner_secret` ที่ไม่มีเจ้าของ ไม่เช่นนั้นงาน SonarQube ที่ใช้ secret นั้นจะล้ม
5. แจ้ง member ที่ใช้ SonarQube ให้เพิ่ม token เอง และ rotate token เดิมถ้ามีบัญชีที่ไม่รู้จัก

## เกณฑ์เสร็จ (Phase A)
- [ ] ค่าเริ่มต้น: ฐานข้อมูลว่างสมัครคนแรกได้เป็น `admin`; คนถัดไปได้ `403`; คำขอพร้อมกันได้ admin คนเดียว
- [ ] `ALLOW_REGISTRATION=true` สมัครได้ role `member`; admin สร้าง member ได้ แต่ member เรียก endpoint เดียวกันได้ `403`
- [ ] เทสต์: สแกนของผู้ใช้ B ไม่มี env จาก `scanner_secret` ของผู้ใช้ A, เจ้าของยังได้ secret ของตัวเอง, กรณี `null` ไม่ฉีด, token ของ DefectDojo ไม่เข้า job
- [ ] สแกนจริงด้วยสองบัญชี ใช้ secret ปลอม ยืนยันว่าบัญชี B ไม่เห็นชื่อ env ของ A และการส่งผลเข้า DefectDojo ยังทำงาน
- [ ] อัปเดต `USER_GUIDE.md`, `docs/DEPLOYMENT.md`, `.env.example` และ `docker-compose.yml`
- [ ] `npm test` + `npm run typecheck` ผ่าน, rebuild `api`/`worker`/`web`, ตรวจ browser ทั้ง desktop และ ~375px
