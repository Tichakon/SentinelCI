# AGENTS.md

โปรเจกต์ **SentinelCI** (`D:\www\security`): Webapp แบบ Standalone สำหรับวาง Git Repository URL แล้วสแกน Source Code ตาม Pipeline `.gitlab-ci.yml` ที่ตั้งค่าหรือ Sync จาก Git Template Repo โดยรันใน Isolated Docker Containers ผ่าน Docker Socket Proxy + Egress Allowlist Proxy แสดง Live Logs + Read-only Report Summary ในเว็บ และส่งผลสแกนไปยัง DefectDojo / รองรับ SonarQube

---

## กฎการทำงาน (Interaction rules)
- **ตอบและคุยกับผู้ใช้เป็นภาษาไทยเสมอ** (อธิบายโค้ด/สถานะงาน/คำถามทั้งหมดเป็นไทย) โค้ด ชื่อไฟล์ คำสั่ง และศัพท์เทคนิคคงภาษาเดิมไว้ได้ — **กฎเข้ม: ข้อความทุกชิ้นที่สื่อกับผู้ใช้ต้องเป็นภาษาไทย** รวมถึงคำตอบสั้น ๆ, รายงานความคืบหน้า, สรุปผลคำสั่ง, คำอธิบาย error และข้อความก่อน/หลัง tool call — ห้ามตอบเป็นภาษาอังกฤษแม้จะเป็นประโยคสั้น ๆ — **ข้อยกเว้นมีแค่: ตัวโค้ด, ชื่อไฟล์, ชื่อคำสั่ง, ชื่อกิ่ง/branch, ชื่อ libraries** เท่านั้น ศัพท์เทคนิคที่แปลเป็นไทยได้ให้แปลหรืออธิบายเป็นไทยก่อน แล้วค่อยวงเล็บภาษาอังกฤษต่อท้ายถ้าจำเป็น
- **เขียนแผน (plan) เป็นภาษาไทย** — แผนการดำเนินงาน แผนฟีเจอร์/การแก้ไข หรือเอกสารวางแผนใด ๆ เขียนเป็นภาษาไทย (โค้ด ชื่อไฟล์ คำสั่ง และศัพท์เทคนิคคงภาษาอังกฤษได้)
- **แผนต้องระบุขนาดงาน (S/M/L) + คาดการณ์เวลาแบบเป็นจริง** — ตอนเริ่มงานทุกชิ้น (สเปก/แผนงาน/งานในคิว) ให้ระบุ **ขนาด S/M/L** พร้อมคาดการณ์ wall-clock ที่พยากรณ์ได้จริง เช่น "เสร็จภายใน session เดียว + รอตรวจรับ" หรือ "แบ่ง 2–3 sessions" และบอกว่าอะไรทำให้ยืดออกไป (เช่น รอผู้ใช้ตรวจรับ/เลือก mockup, รอ build Docker image, รอเชื่อม DefectDojo/SonarQube จริง) — **ห้ามใช้หน่วย "วันคนทำ" (human-days)** — ถ้าระหว่างทำพบว่าขนาดงานโตขึ้นชัดเจน (S→M ฯลฯ) ให้แจ้งผู้ใช้ทันทีไม่ต้องรอจนจบ
- **เอกสารยาวให้เขียนเป็นช่วง ๆ (chunked writes) กัน request timeout** — สเปก/แผนงาน/เอกสารที่ยาว (เกิน ~300 บรรทัด หรือมีโค้ดบล็อกใหญ่หลายก้อน) ห้ามเขียนรวดเดียวจบใน tool call เดียว ให้เขียนส่วนแรกด้วย Write แล้วต่อท้ายทีละก้อน
- **อนุญาตและส่งเสริมให้ใช้ sub-agent** — เมื่อมีงานที่เป็นอิสระต่อกัน, ค้นหา/สำรวจหลายไฟล์, หรือแยก task แบบ parallel ให้ส่ง sub-agent (เช่น `explore` / `generalPurpose`) เพื่อทำงานแต่ละส่วนพร้อมกัน แล้วรวมผลกลับมาเป็นภาษาไทย
- **กฎการทำงานของ sub-agent — ต้องระบุระดับ effort ตามลักษณะงานทุกครั้ง:**
  - แก้โค้ด 1–2 บรรทัด / ตรวจซ้ำหลังแก้ / เช็คง่าย ๆ → ระดับต่ำ (low)
  - เขียนโค้ดตามสเปกชัด / รีวิวขอบเขตแคบ → ระดับกลาง–สูง (medium–high)
  - รีวิวภาพรวม / ออกแบบ / ไล่บั๊กยาก → ระดับสูงขึ้นไป (high+)
  - แจ้งระดับ effort ที่ใช้ให้ผู้ใช้ทราบในรายงานความคืบหน้าทุกครั้ง
- **ใช้ skill ที่มีให้เหมาะสมตามลักษณะงาน** — เมื่อมีงานที่ตรงกับขอบเขตของ skill ที่มีอยู่ ให้เรียกใช้ตาม skill แทนการทำงานแบบทั่วไป
- **เมื่อสร้างไฟล์ `AGENTS.md` ให้โปรเจกต์ใด ๆ ให้คัดลอกกฎในหัวข้อนี้ลงไปในไฟล์นั้นด้วย**
- **ความปลอดภัย Sandbox & Runner (Scanner Safety)** — ห้ามลดระดับความปลอดภัยของ Job Container (`Privileged: false`, `CapDrop: ['ALL']`, `no-new-privileges:true`, `ReadonlyRootfs: true`, Image Allowlist, Egress Allowlist, การบล็อก `file://` และ path traversal) หรือเปิดสิทธิ์ `docker-proxy` (`EXEC=0`, `SWARM=0`, `SECRETS=0`, `BUILD=0`) โดยไม่ได้รับอนุมัติจากผู้ใช้ก่อน
- **การจัดการความลับ (Secrets handling)** — ห้าม print/log/commit secret ใด ๆ (`VAULT_MASTER_KEY`, `JWT_SECRET`, Git PAT/SSH Key, `DEFECTDOJO_API_TOKEN`, `SONAR_TOKEN`, รหัสผ่าน DB) และต้องผ่าน `[MASKED]` เสมอก่อนส่ง Log ออก Redis/SSE หรือบันทึกลงไฟล์; ห้ามเก็บ secret เป็น plaintext ใน DB (ต้องเข้ารหัสผ่าน `@scanner/db` `encryptSecret`/`decryptSecret` เสมอ)
- **ทดสอบก่อนแก้ logic (TDD สำหรับ Core Logic & API Lifecycle)** — งานลอจิกสำคัญใน `packages/pipeline-core` (YAML parser, resolver, policy), `packages/report-summary` (SARIF/JSON parser, secret redaction), `packages/db` (crypto) และ security boundary ใน `apps/worker` ให้ทำ **TDD** (เขียนเทสต์ที่ยัง fail ก่อนเขียนโค้ดจริง) · **API Safety:** ห้ามใส่ write side-effect/backfill ใน `GET` endpoint และทุก route ที่มี `DELETE` + Foreign Key (`SET NULL`/`CASCADE`) ต้องมีเทสต์ lifecycle (`parent + child → DELETE parent → GET list` ไม่คืนชีพและไม่พัง) — งาน UI/หน้าเว็บไม่บังคับ TDD ให้ใช้กฎ Verification ก่อนส่งให้ผู้ใช้แทน
- **อัปเดตคู่มือผู้ใช้เสมอ** — ทุกครั้งที่เพิ่ม/แก้ไขฟีเจอร์ผู้ใช้, หน้า UI, API หรือพฤติกรรมการสแกน ต้องอัปเดต `apps/web/content/USER_GUIDE.md` (คู่มือการใช้งานสำหรับผู้ใช้บนหน้า `/guide` ไม่ใช่คู่มือติดตั้ง) ในงาน/commit เดียวกัน และถ้าเปลี่ยนสิทธิ์หรือข้อกำหนดให้แก้ `docs/USER_MATRIX.md` กับ `docs/REQUIREMENTS.md` ด้วย
- **กติกา Git (Git workflow)** — แตก branch ใหม่ก่อนเริ่มงานที่ไม่ใช่แค่แก้บั๊กเล็กน้อย และไม่ commit โดยไม่ได้รับอนุมัติ — **ยกเว้นธรรมเนียม auto-merge: งานที่ผ่าน final review ครบ (test + typecheck ผ่าน + rebuild Docker + browser verify ด้วยตัวเองแล้ว + ไม่มี Critical/Important ค้าง) ให้ commit/merge/rebuild container/push เองทันที แล้วรายงานให้ผู้ใช้ตรวจตามหลัง — ยกเว้นงานที่แก้ Security Sandbox Policy หรือ Schema/Migration หนัก ยังต้องถามก่อนทุกครั้ง** · **หลังจบงาน verify แล้ว: ลบเนื้อใน `.cursor/tmp/` ทิ้งเสมอ**
- **ห้ามรันบนเครื่อง host** — อย่ารัน `api`, `worker`, `web`, `postgres`, `redis` หรือ `drizzle-kit` แบบรันเซิร์ฟเวอร์ตรง ๆ บนเครื่อง host ให้รันผ่าน Docker Compose เสมอ (`docker compose up -d --build`, `docker compose exec api ...`) เพื่อให้สภาพแวดล้อมตรงกับ production
- **รับเรื่องใหม่ → brainstorm → สร้าง issue → commit/push แล้วหยุด** — เมื่อผู้ใช้โยน requirement / งานใหม่จากแชท (ยังไม่มีไฟล์ใน `.cursor/issues/` หรือยังไม่ `@` ชี้ข้อ):
  1. **brainstorm ก่อน** — ขอบเขต แนวทาง ขนาด S/M/L + สิ่งที่ทำให้ยืด
  2. **สร้างไฟล์ issue** ใน `.cursor/issues/` (รากคิวเปิด — ไม่ใส่ใน `done/` หรือ `parked/` เว้นผู้ใช้สั่งจอดชัด) และอัปเดตตารางใน `.cursor/issues/README.md`
  3. **commit + push ทันที** เฉพาะไฟล์คิว (issue ใหม่ + `README.md` ของ issues + ถ้าแก้ `AGENTS.md`)
  4. **จบ session รับเรื่อง** — แจ้ง path ไฟล์ issue แล้วให้ผู้ใช้กด New Chat เอง แล้วสั่งทำข้อนั้นด้วย `@` — **ห้าม** เริ่ม mockup / เขียนสเปกเต็ม / implement ใน session รับเรื่อง เว้นแต่ผู้ใช้สั่งข้ามขั้นตอนชัดเจน · **ยกเว้น:** แก้บั๊กเล็ก / typo / หนึ่งบรรทัดที่ขอบเขตชัด ทำตรงได้โดยไม่บังคับสร้าง issue
- **สถานะ issue = ตำแหน่งโฟลเดอร์** — ราก `.cursor/issues/` = คิวเปิด; `parked/` = จอดไว้ (ต้องมีเหตุผล 1 บรรทัดในหัวไฟล์ + อัปเดต README); `done/` = เสร็จแล้ว (ห้ามลบ) · เมื่อทำ issue จบและทดสอบผ่านแล้ว: (1) ย้ายไป `.cursor/issues/done/` (2) อัปเดต `.cursor/issues/README.md` (3) ลบเนื้อใน `.cursor/tmp/` (4) สรุปไฟล์ที่แก้สั้น ๆ แล้วแจ้งผู้ใช้กด New Chat
- **Mockup ก่อนทำ UI (ใน session ที่ `@` issue แล้ว)** — เมื่อทำงานที่มี UI ใหม่/ปรับ layout ใหญ่ ให้สร้าง mockup อย่างน้อย 2–3 แบบให้เลือกก่อน implement (ใช้ visual companion ถ้าพร้อมใช้) และเมื่อผู้ใช้เลือกแล้วเดินต่อสเปก/แผน/โค้ดจนจบได้ทันทีโดยไม่ต้องรอ confirm ขั้นกลาง
- **ออกแบบ UI คิดมือถือตั้งแต่แรก (responsive-first)** — งาน UI ใหม่/แก้ layout ต้องใช้งานได้ที่ความกว้าง ~**375px** คู่กับ desktop (ตารางกว้างห่อ `overflow-x-auto`, แถว flex ยาวใช้ `min-w-0` + wrap/truncate, ฟอร์มหลายช่อง stack บนจอแคบ)
- **Verification ก่อนส่งให้ผู้ใช้** — ก่อนบอกว่า "เสร็จแล้ว/เข้าได้" ต้องตรวจจริง:
  - รัน `npm test` และ `npm run typecheck` ให้ผ่าน 0 errors
  - หลังแก้โค้ดฝั่ง `api` / `worker` / `web` ต้อง `docker compose up -d --build <service>` แล้วตรวจ HTTP จริงผ่านพอร์ตฝั่ง Host (`http://localhost:3010`, `http://localhost:4000/api/health`)
  - งาน UI/frontend ต้องตรวจใน browser จริง (Playwright หรือ browser-use) ทั้ง desktop และ ~375px ดูไม่มี runtime error / layout แตก
  - หากแก้ `packages/db/src/schema.ts` ต้อง push schema ก่อน verify ด้วย `docker compose run --rm -T -w /app/packages/db api npx drizzle-kit push --force` (`exec` ใช้ไม่ได้เมื่อ `api` รีสตาร์ตซ้ำเพราะขาดคอลัมน์; ใน Git Bash ต้องตั้ง `MSYS_NO_PATHCONV=1`)
- **วิเคราะห์กฎก่อน commit** — ก่อน commit แต่ละรอบ ทบทวนบทเรียนถาวรที่เกิดซ้ำได้แล้ว merge ลง `AGENTS.md` (ไม่ append ให้บวม)

---

## Stack เทคโนโลยี
- **Monorepo:** TypeScript 5 + npm workspaces (`apps/*`, `packages/*`), Node 22 Alpine ใน Docker
- **Frontend (`apps/web`):** Next.js 15 (App Router) + React 19 + Tailwind CSS + Monaco Editor (`@monaco-editor/react` เสิร์ฟจากเว็บเราเองผ่าน `components/monaco-local.ts` ห้ามโหลดจาก CDN; Monaco ฝัง `dompurify` ไว้เอง จึงสลับใน `next.config.ts` แทน `overrides`) + `react-markdown`/`remark-gfm` (หน้า `/guide`)
- **Backend API (`apps/api`):** Fastify 5 + `@fastify/jwt` + Zod + BullMQ Producer + Redis Pub/Sub (SSE Live Logs)
- **Worker (`apps/worker`):** BullMQ Worker + Dockerode (คุยผ่าน `tecnativa/docker-socket-proxy`) + Squid Egress Allowlist Proxy + DefectDojo `/api/v2/import-scan/` Client
- **Database & Cache:** PostgreSQL 16 + Drizzle ORM (`packages/db`), Redis 7
- **Testing:** Vitest (`npm test`), TypeScript (`npm run typecheck`)

---

## โครงสร้างโปรเจกต์
- `apps/web/` — Next.js UI (พอร์ต `3010` → `3000` ใน container) และคู่มือผู้ใช้ `apps/web/content/USER_GUIDE.md` (เรนเดอร์ที่ `/guide`)
- `apps/api/` — Fastify REST API + SSE Log Stream (พอร์ต `4000`) และงานเบื้องหลัง: ตั้งเวลาสแกน (`services/scan-scheduler.ts`) กับแจ้งเตือน (`services/notifications/`); สแกนใหม่ต้องสร้างผ่าน `services/create-scan.ts` เท่านั้น
- `apps/worker/` — BullMQ Scan Worker + Hardened Docker Runner + Artifact Extractor + DefectDojo Sync
- `packages/pipeline-core/` — ตัวแปลง `.gitlab-ci.yml`, `include: local` / `extends` Resolver และ Security Policy Validator
- `packages/report-summary/` — Light Parser สำหรับ SARIF 2.1.0, Semgrep JSON, Trivy JSON, Gitleaks JSON และ DefectDojo `scan_type` Mapper
- `packages/db/` — Drizzle ORM Schema (16 ตาราง) และ AES-256-GCM Credential Vault (`crypto.ts`); เทสต์ที่ต้องใช้ Foreign Key จริงให้ใช้ `createTestDb()` จาก `@scanner/db/testing`; สิทธิ์โปรเจกต์/สแกนตรวจผ่าน `apps/api/src/services/project-access.ts` เท่านั้น ห้ามเทียบ `projects.created_by`; ชื่อที่ส่งไป DefectDojo/SonarQube ใช้ค่าที่เก็บใน `projects` ผ่าน `apps/worker/src/scan-identity.ts` เท่านั้น ห้ามสร้างจากชื่อโปรเจกต์ เพราะชื่อซ้ำจะปิด findings ของโปรเจกต์อื่น
- `infra/docker/` — `api.Dockerfile`, `worker.Dockerfile`, `web.Dockerfile`
- `infra/egress-proxy/squid.conf` — กฎ Egress Allowlist Proxy สำหรับ Job Containers (host ภายในวง Private เปิดผ่าน `EGRESS_INTERNAL_HOSTS` เท่านั้น; เครื่องมือ Java เช่น `sonar-scanner` ไม่อ่าน `HTTPS_PROXY` ต้องส่ง `-Dsonar.scanner.proxyHost/proxyPort`)
- `docker-compose.yml` — รันทั้งระบบ (มี profile `dev-dojo` สำหรับเปิด DefectDojo ทดสอบบนเครื่องเดียว)
- ฐานข้อมูลช่องโหว่ Trivy ใช้ร่วมกันผ่าน volume `trivy_db` (`apps/worker/src/trivy-db.ts`) — Job Container ต้อง mount แบบ **อ่านอย่างเดียว** เสมอ เพราะสมาชิกเขียน YAML เองได้ และอาจแก้เพื่อซ่อนช่องโหว่ในสแกนของคนอื่น

---

## คำสั่งรัน / พัฒนา (ผ่าน Docker เสมอ)
```bash
# รันทั้งระบบ (Production / เชื่อม DefectDojo เครื่องอื่น)
docker compose up -d --build

# รันพร้อม DefectDojo สำหรับทดสอบบนเครื่องเดียว
docker compose --profile dev-dojo up -d --build

# Push schema ลง PostgreSQL
docker compose exec -T -w /app/packages/db api npx drizzle-kit push --force

# ดูสถานะและ log
docker compose ps
docker compose logs -f api worker

# ทดสอบ Unit Tests & Typecheck ทั้ง Monorepo
npm test
npm run typecheck
```

---

## Strict Context & Token Saving Rules
- ห้ามอ่านหรืออัปเดตไฟล์ roadmap เก่าในระหว่าง session โค้ดประจำวัน — ยึดไฟล์ issue ใน `.cursor/issues/` ที่ผู้ใช้ `@` เป็นหลัก 100%
- **สถานะ issue = ตำแหน่งโฟลเดอร์:** ราก `.cursor/issues/` = คิวเปิด · `parked/` = จอดไว้ · `done/` = เสร็จแล้ว (ห้ามลบ) + อัปเดต `.cursor/issues/README.md`
- เมื่อทำ issue เสร็จและทดสอบผ่านแล้ว: ย้ายไป `done/` → อัปเดต `README.md` → ลบเนื้อใน `.cursor/tmp/` → สรุปสั้น ๆ → แจ้งผู้ใช้กด New Chat
