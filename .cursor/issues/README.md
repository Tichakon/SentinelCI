# Issue Queue — SentinelCI

สถานะของงานยึดตามตำแหน่งโฟลเดอร์:
- **ราก (`.cursor/issues/`)** — คิวเปิดที่พร้อมหยิบมาทำ
- **`parked/`** — จอดไว้ชั่วคราว (ยังไม่ทำ / รอเงื่อนไข)
- **`done/`** — ทำเสร็จ ผ่านการตรวจสอบ และ merge แล้ว (เก็บประวัติ ห้ามลบ)

## คิวเปิด (Open)
| ข้อ | หัวข้อ | ขนาด | สถานะ |
|---|---|---|---|
| [010](./010-project-standards-readiness-check.md) | ตรวจมาตรฐานโครงสร้างโปรเจกต์ (Project Readiness) — Phase A: job มาตรฐานใน Pipeline ส่งผลเป็น SARIF / Phase B: การ์ด Project Readiness ใน SentinelCI | L (แบ่ง 2 sessions) | เปิด — รอตอบคำถามเปิดก่อนเริ่ม Phase B |
| [011](./011-trivy-db-cache-across-scans.md) | Trivy โหลด Vulnerability DB ใหม่ทุกสแกน — ทำ cache ข้ามสแกน (เลือก volume แชร์ / DB `:ro` อัปเดตตามรอบ / mirror ภายใน) | M | เปิด — รอผู้ใช้เลือกทางเลือก + อนุมัติแตะ Sandbox Policy |
| [012](./012-compose-fixed-network-volume-names.md) | ชื่อ network/volume ของ Job Container ผูกกับชื่อโฟลเดอร์ ทำให้สแกนล้มเมื่อ clone ลงโฟลเดอร์อื่น — กำหนด `name:` ตายตัวใน compose | S | เปิด |
| [013](./013-scanner-secret-key-collision-and-scoping.md) | `scanner_secret` ที่ key ซ้ำทับกันแบบสุ่ม + ถูกฉีดให้ทุกสแกนทุกโปรเจกต์ — ขั้นต่ำ: ลำดับแน่นอน+เตือน / เต็ม: ผูกตามโปรเจกต์ | S–M (เต็ม M–L) | เปิด — เต็มรูปแบบต้องถามก่อนแก้ schema |
| [014](./014-pipeline-template-gitleaks-html-lighter-image.md) | job `gitleaks-html` ใช้ image semgrep เพียงเพื่อรัน python → เปลี่ยนเป็น `python:3.12-alpine` | S | เปิด — ต้องหา Starter Template ต้นทางก่อน |
| [016](./016-docker-proxy-log-leaks-job-env-secrets.md) | **Secret ของงานสแกน (SONAR_TOKEN ฯลฯ) รั่วเป็น plaintext ใน log ของ docker-proxy** เพราะ dockerode ส่ง Env ใน query string — ย้ายไป body + ล้าง log เดิม | S | เปิด — **เร่งด่วน (ละเมิดกฎ Secrets handling)** ผู้ใช้ต้อง rotate token ที่เคยรั่ว |
| [017](./017-disk-cleanup-orphan-workspaces-and-retention.md) | ตัวเก็บกวาดดิสก์: workspace กำพร้าตอน worker ล้ม/restart กลางสแกน + อายุของ artifacts + วิธีล้าง image เก่า | S–M | เปิด — รอตอบคำถามเปิด (ค่าเริ่มต้นอายุ artifacts, ไม่แตะสิทธิ์ docker-proxy) |
| [018](./018-semgrep-fingerprint-normalize-for-defectdojo.md) | ผล Semgrep ใน DefectDojo ผิด (Active 1 / Mitigated 280) เพราะ fingerprint เป็น `requires login` ซ้ำทุกข้อ — ปรับค่าฝั่ง worker ก่อนส่ง | S | เปิด |
| [019](./019-defectdojo-test-button-false-negative.md) | ปุ่มทดสอบ DefectDojo แจ้ง 403 กับบัญชีที่ไม่ใช่ admin ทั้งที่ token ใช้ได้ — เปลี่ยน endpoint เป็น `/api/v2/product_types/` | S | เปิด |
| [020](./020-live-log-shows-raw-json-events.md) | Live Log บนหน้า `/scans/[id]` แสดงเป็น JSON ดิบ (`{"type":"log",...}`) เพราะอ่านฟิลด์ผิด (`line`/`message` แทน `chunk`) — แก้ตัวแปลง event + เทสต์ | S | เปิด |
| [022](./022-templates-manager-ux-and-delete.md) | ปรับปรุงหน้า Templates Manager (`/templates`) — เพิ่มการลบ Template/Git Source, ค้นหา/กรอง, Duplicate/Fork, แจ้งเตือน Git-synced, Unsaved guard, Pipeline summary และทางลัด New Scan | M | เปิด |

## จอดไว้ (Parked)
| ข้อ | หัวข้อ | เหตุผล |
|---|---|---|
| — | *(ว่าง)* | — |

## เสร็จแล้ว (Done)
| ข้อ | หัวข้อ | หมายเหตุ |
|---|---|---|
| [021](./done/021-incremental-artifacts-per-job.md) | แสดง Artifacts ทันทีเมื่อแต่ละ Job เสร็จ (Incremental Artifacts) ไม่ต้องรอทั้ง pipeline จบ | เพิ่ม `ScanArtifactCollector` + atomic copy/write (`.sentinelci-tmp-*`) ใน `apps/worker/src/artifacts.ts` (dedupe findings/dojoItems ข้าม job + 2 tests), Worker สกัด artifact ทันทีหลังแต่ละ job จบพร้อมส่ง SSE `artifacts_updated`, API ซ่อนไฟล์ `.sentinelci-tmp-*` (+ 1 test), หน้า `/scans/[id]` รีเฟรชรายการ artifacts อัตโนมัติระหว่างสแกนเมื่อรับ SSE/job จบ/สลับแท็บ, อัปเดตคู่มือ `/guide` |
| [011](./done/011-eol-eos-detection.md) | ตรวจ EOL / EOS ของ Runtime, Base Image และ Framework ที่โปรเจกต์ใช้ แล้วแสดงผลบนหน้าผลสแกน | เพิ่ม offline snapshot จาก `endoflife.date` 26 เทคโนโลยี (`scripts/update-eol-snapshot.mjs`, `packages/report-summary/src/eol*.ts` + 6 unit tests), คอลัมน์ `scans.eol_report_json`, Worker scan แบบ read-only (`apps/worker/src/eol-scan.ts`), การ์ด **EOL / EOS Status** พร้อมลิงก์ `endoflife.date` บนหน้า `/scans/[id]`, อัปเดตคู่มือ `/guide` |
| [015](./done/015-clone-ignore-paths.md) | กำหนด "Ignore paths" ตอน clone (sparse-checkout) เพื่อข้ามไฟล์/โฟลเดอร์ที่ checkout ไม่ได้ เช่น ชื่อไฟล์ยาวเกิน 255 ไบต์ | เพิ่ม `normalizeIgnorePaths`/`buildSparseCheckoutContent` ใน pipeline-core (13 tests), `safeGitClone` รับ `ignorePaths` + `checkoutWithIgnorePaths` + hint เมื่อ `Filename too long` (6 tests กับ git จริง), คอลัมน์ nullable `projects.ignore_paths` และ `scans.ignore_paths`, API `/api/scans` และ `/api/projects`, ช่อง textarea ใน `/scans/new` และฟอร์มโปรเจกต์, อัปเดตคู่มือ `/guide`; ข้อจำกัด: Gitleaks อ่านจาก git objects อาจยังเห็น path ที่ข้าม; ยังไม่ได้ตรวจ UI ที่ ~375px ด้วย browser |
| [009](./done/009-project-groups-and-git-repo-import.md) | Project Groups และนำเข้า Repository จาก Git Provider ด้วย Personal Access Token | เพิ่มตาราง `project_groups` + `projects.group_id`, API CRUD `/api/project-groups`, `POST /api/git/provider-repos` (GitHub/GitLab/Self-Hosted + SSRF guard + 7 unit tests), `POST /api/projects/bulk-import` (รองรับ Auto-group ตาม Namespace), UI `/projects` แบบ Filter Pills + Group Manager + Import Wizard (responsive 375px), อัปเดตคู่มือ `/guide` |
| [008](./done/008-engagement-report-export.md) | ดาวน์โหลดรายงานระดับ Engagement หลายรูปแบบ (HTML / PDF / CSV) จาก SentinelCI | เพิ่ม `GET /api/scans/:id/engagement-report?format=html|pdf|csv` ดึงข้อมูลจาก DefectDojo API v2 (พร้อม pagination, XSS escape, CSV formula injection protection, UTF-8 BOM, PDF ด้วย `pdfkit` + 11 unit tests), ปุ่ม **Report HTML / PDF / CSV** บน `/scans/[id]`, ทดสอบ E2E กับ DefectDojo จริงและ ~375px แล้ว, อัปเดตคู่มือ `/guide` (ไม่ทำ Excel/JSON ตามที่ผู้ใช้เลือก) |
| [007](./done/007-sonarqube-results-to-defectdojo.md) | ส่งผล SonarQube เข้า DefectDojo อัตโนมัติผ่าน Pipeline (Generic Findings Import จาก `sonarqube-issues.json`) | `sonarqube-issues.json` ไม่ถูกส่งเข้า DefectDojo มาก่อน → ตอนนี้ Worker สร้าง payload `dojo-generic.json` แล้วส่ง Test `SonarQube` อัตโนมัติ (+ retry, dedupe ด้วย key ของ SonarQube), E2E ผ่านกับ DefectDojo จริง, อัปเดตคู่มือ `/guide` |
| [006](./done/006-dashboard-latest-scan-per-project.md) | Security Dashboard ยึดผลสแกนล่าสุดของแต่ละโปรเจกต์ (ไม่บวกทบทุกครั้งที่สแกนซ้ำ) | `GET /api/projects` เพิ่ม `latestCompletedScan` (ฟังก์ชันเลือกผลล่าสุดที่สำเร็จ + 6 unit tests), การ์ดสรุป Dashboard นับจากผลสำเร็จล่าสุดของแต่ละโปรเจกต์เท่านั้น, ป้าย **Latest** ในตาราง, อัปเดตคู่มือ `/guide` |
| [004](./done/004-egress-allowlist-sync-to-squid.md) | ซิงก์ Egress Allowlist จากหน้า `/settings` ไปยัง `egress-proxy` (Squid) อัตโนมัติ | เพิ่ม domain validator + atomic file sync (`egress-allowlist.ts` + 8 unit tests), ซิงก์ตอน API start และตอนบันทึก `/api/settings/policy`, shared volume `egress_dynamic` (`:rw` ที่ `api`, `:ro` ที่ `egress-proxy`), watcher `entrypoint.sh` รัน `squid -k parse && squid -k reconfigure` อัตโนมัติ, อัปเดต UI `/settings` และคู่มือ `/guide` |
| [005](./done/005-sonarqube-local-profile-and-scan-integration.md) | รองรับการสแกนด้วย SonarQube (Profile `dev-sonar` + ปุ่ม Open SonarQube อัตโนมัติ) | เพิ่ม profile `dev-sonar` (`sonarqube:26.12.0.136340-community`) ใน `docker-compose.yml`, เพิ่ม `sonarqube` ใน `NO_PROXY`, แก้สิทธิ์ workspace สำหรับ non-root scanner (`makeWorkspaceWritable`), parser ดึง SonarQube URL จาก log ที่ mask `SONAR_HOST_URL` + URL rewriting, parser `sonarqube-issues.json`, ตัวอย่าง multi-branch `sonarqube-scan` + `sonarqube-export` ใน `/guide` และทดสอบ E2E ผ่านแล้ว |
| [003](./done/003-scan-artifacts-download-and-html-preview.md) | ดาวน์โหลดไฟล์ Artifacts และพรีวิว `.html` (sandbox) ในหน้าผลสแกน | แท็บ Artifacts ในหน้า `/scans/[id]`, API `GET /api/scans/:id/artifacts` และ `/artifacts/file` (ป้องกัน path traversal/symlink, ซ่อน logs และ manifest), ปรับ Starter template ให้มี `artifacts: paths`, อัปเดตคู่มือ |
| [002](./done/002-project-grouping-by-git-url.md) | Projects จัดกลุ่มการสแกนตาม Git URL (แนวทาง A) | เพิ่มตาราง `projects` + `scans.project_id`, API `/api/projects`, Backfill อัตโนมัติ, หน้า `/projects` และ `/projects/[id]`, prefill ใน `/scans/new` |
| [001](./done/001-credentials-vault-ux-and-lifecycle.md) | ปรับปรุง Credentials Vault UX, Validation, Rotate และ Lifecycle | เพิ่ม Dynamic Form Modal, Rotate, Test Connection, Usage Check, Metadata & Expiration |
| — | MVP Foundation (Tasks 1–7 + Docker + `/guide`) | วางโครงสร้างและรันบน Docker เรียบร้อยแล้ว |
