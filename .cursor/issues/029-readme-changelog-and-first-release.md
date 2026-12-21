# Issue 029: จัดทำ `README.md`, `CHANGELOG.md` และออก Release แรก

- **ขนาดงาน:** **S** (เสร็จภายใน session เดียว)
- **สิ่งที่อาจทำให้ยืด:** รอผู้ใช้ตัดสินใจภาษาของ `README.md`, เลขเวอร์ชันแรก (`v0.1.0` vs `v1.0.0`) และสิทธิ์ `gh` CLI สำหรับสร้าง GitHub Release บน `Tichakon/SentinelCI`

---

## บริบทและปัญหา
ปัจจุบันโปรเจกต์ **SentinelCI** มีฟีเจอร์ครบตั้งแต่ MVP จนถึงการปิดช่องโหว่ความปลอดภัยระดับ P0/P1 และระบบเก็บกวาดดิสก์ (Issue 001–028) แล้ว แต่ยังไม่มี:
1. `README.md` ที่รากโปรเจกต์ (ผู้เข้ามาดู repo บน GitHub ยังไม่เห็นภาพรวม, สถาปัตยกรรม และวิธีเริ่มต้นใช้งาน)
2. `CHANGELOG.md` สำหรับบันทึกประวัติการเปลี่ยนแปลงอย่างเป็นระบบ
3. Git Tag และ GitHub Release สำหรับอ้างอิงเวอร์ชัน

---

## ขอบเขตงาน (Scope)

### 1. `README.md` (รากโปรเจกต์)
- แนะนำ **SentinelCI** และจุดเด่นหลัก (Standalone `.gitlab-ci.yml` security scanner ใน Isolated Docker Sandbox)
- สรุปฟีเจอร์สำคัญ:
  - Hardened Job Containers (`Privileged: false`, `CapDrop: ALL`, `ReadonlyRootfs`, `docker-socket-proxy`, เครือข่าย `scanner_jobs` แยกขาด + Squid Egress Allowlist Sync)
  - รองรับ `.gitlab-ci.yml` (`include: local`, `extends`, Starter & Git-synced Templates Manager)
  - Live Logs (SSE), Incremental Artifacts + Sandboxed HTML Preview, Report Summary (SARIF, Semgrep, Trivy + Secrets, Gitleaks, SonarQube) และ EOL/EOS Detection
  - Projects & Project Groups, Git Provider Bulk Import (GitHub / GitLab / Self-Hosted), Clone Ignore Paths (sparse-checkout)
  - Credentials Vault (AES-256-GCM) พร้อม Rotate / Test Connection / Expiration
  - เชื่อมต่อ DefectDojo (Auto Import + Engagement Report HTML/PDF/CSV) และ SonarQube (`dev-sonar` profile)
  - Disk Cleanup (Orphan Workspace & Artifact Retention)
- สถาปัตยกรรมย่อ (Web / API / Worker / Postgres / Redis / Docker Socket Proxy / Egress Proxy)
- Quick Start ด้วย `docker compose up -d --build` (รวม profile `dev-dojo` และ `dev-sonar`)
- ลิงก์ไปยังเอกสารที่มีอยู่แล้ว: `docs/DEPLOYMENT.md` และคู่มือผู้ใช้ (`apps/web/content/USER_GUIDE.md` / หน้า `/guide`)
- สรุปคำสั่งทดสอบ (`npm test`, `npm run typecheck`)

### 2. `CHANGELOG.md`
- ใช้รูปแบบ **Keep a Changelog** + **Semantic Versioning**
- สรุปการเปลี่ยนแปลงทั้งหมดตั้งแต่ MVP Foundation จนถึง Issue `017` / `028` แบ่งหมวดชัดเจน:
  - `Added` — ฟีเจอร์หลักทั้งหมด
  - `Security` — การปิดช่องโหว่ IDOR/SSRF, Sandbox Network/Squid/Symlink Hardening, แก้ Secret Leak ใน `docker-proxy`
  - `Fixed` — การแก้บั๊ก Reliability, Report Parsers และ UX
- เพิ่มหัวข้อ `[Unreleased]` สำหรับงานในอนาคต

### 3. Release & Versioning
- กำหนด `"version"` ใน `package.json` ให้ตรงกับเวอร์ชันที่ออก (ถ้าต้องการ)
- สร้าง annotated git tag (เช่น `git tag -a v1.0.0 -m "Release v1.0.0"`) และ push tag ขึ้น `origin`
- สร้าง GitHub Release บน `https://github.com/Tichakon/SentinelCI` พร้อม Release Notes จาก `CHANGELOG.md` (ผ่าน `gh release create` หรือเตรียมข้อความให้คัดลอกหากยังไม่ได้ล็อกอิน `gh`)

---

## คำถามเปิดที่ต้องยืนยันก่อนเริ่มทำ
1. **ภาษาของ `README.md`:** ต้องการเป็นภาษาอังกฤษล้วน (มาตรฐาน GitHub), ภาษาไทยล้วน หรือภาษาอังกฤษเป็นหลักแล้วมีสรุป/ลิงก์คู่มือภาษาไทย?
2. **เลขเวอร์ชันแรก:** ต้องการออกเป็น `v1.0.0` หรือ `v0.1.0`?
3. **GitHub Release:** ต้องการให้รัน `gh release create` ขึ้น GitHub จริงเลย หรือแค่สร้าง `CHANGELOG.md` + push git tag ก่อน?

---

## เกณฑ์การตรวจรับ (Acceptance Criteria)
- [ ] มี `README.md` ที่รากโปรเจกต์ เนื้อหาตรงกับพอร์ต คำสั่ง และฟีเจอร์ปัจจุบันใน `docker-compose.yml`
- [ ] มี `CHANGELOG.md` รูปแบบ Keep a Changelog ครอบคลุมประวัติหลักถึงสถานะปัจจุบัน
- [ ] มี git tag เวอร์ชันแรกถูกสร้างและ push ขึ้น `origin` (และ GitHub Release ตามที่ผู้ใช้เลือก)
- [ ] `npm test` และ `npm run typecheck` ยังผ่านตามปกติ
