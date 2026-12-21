# Issue Queue — SentinelCI

สถานะของงานยึดตามตำแหน่งโฟลเดอร์:
- **ราก (`.cursor/issues/`)** — คิวเปิดที่พร้อมหยิบมาทำ
- **`parked/`** — จอดไว้ชั่วคราว (ยังไม่ทำ / รอเงื่อนไข)
- **`done/`** — ทำเสร็จ ผ่านการตรวจสอบ และ merge แล้ว (เก็บประวัติ ห้ามลบ)

## คิวเปิด (Open)
| ข้อ | หัวข้อ | ขนาด | สถานะ |
|---|---|---|---|
| [010](./010-project-standards-readiness-check.md) | ตรวจมาตรฐานโครงสร้างโปรเจกต์ (Project Readiness) — Phase A: job มาตรฐานใน Pipeline ส่งผลเป็น SARIF / Phase B: การ์ด Project Readiness ใน SentinelCI | L (แบ่ง 2 sessions) | เปิด — รอตอบคำถามเปิดก่อนเริ่ม Phase B |

## จอดไว้ (Parked)
| ข้อ | หัวข้อ | เหตุผล |
|---|---|---|
| — | *(ว่าง)* | — |

## เสร็จแล้ว (Done)
| ข้อ | หัวข้อ | หมายเหตุ |
|---|---|---|
| [011](./done/011-eol-eos-detection.md) | ตรวจ EOL / EOS ของ Runtime, Base Image และ Framework ที่โปรเจกต์ใช้ แล้วแสดงผลบนหน้าผลสแกน | เพิ่ม offline snapshot จาก `endoflife.date` 26 เทคโนโลยี (`scripts/update-eol-snapshot.mjs`, `packages/report-summary/src/eol*.ts` + 6 unit tests), คอลัมน์ `scans.eol_report_json`, Worker scan แบบ read-only (`apps/worker/src/eol-scan.ts`), การ์ด **EOL / EOS Status** พร้อมลิงก์ `endoflife.date` บนหน้า `/scans/[id]`, อัปเดตคู่มือ `/guide` |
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
