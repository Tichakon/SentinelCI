# 030 — Default Pipeline Template และ Default Policy Allowlists (Image + Egress) แบบติดมากับ Deploy

## ที่มา
ปัจจุบันเมื่อ Deploy SentinelCI ใหม่บนฐานข้อมูลว่าง:
1. ตาราง `templates` ยังว่าง (ไม่มี Default Template ที่พร้อมใช้งานทันที; ฝั่งหน้าเว็บมีแค่ `NEW_TEMPLATE_STARTER` สั้น ๆ ใน `apps/web/src/app/templates/page.tsx` และ `DEFAULT_OVERRIDE_YAML` ใน `apps/web/src/app/scans/new/page.tsx`)
2. ตาราง `system_policies` (`key = 'default'`) ยังไม่มีแถวเริ่มต้น ทำให้ `imageAllowlist` และ `egressAllowlist` เป็น `[]` — เมื่อผู้ใช้สร้างหรือรันสแกนทันทีจะติด Image Allowlist violation จนกว่าแอดมินจะเข้าไปกรอกใน `/settings` เอง

ผู้ใช้ต้องการให้ฝัง (seed) **Default Pipeline Template** ครบชุด (Semgrep + Trivy + Gitleaks + SonarQube พร้อม HTML reports) รวมถึง **Default Image Allowlist** และ **Default Egress Allowlist** ไว้ในโค้ด เพื่อให้คนที่นำโปรเจกต์ไป Deploy ใหม่ได้ค่าเริ่มต้นพร้อมใช้งานทันที

---

## ขอบเขตงาน (Scope)

### 1. Default Pipeline Template (ติดมากับระบบ)
เก็บไฟล์หรือ constant กลาง (เช่นใน `apps/api/src/services/bootstrap-defaults.ts` หรือแชร์ผ่าน `packages/pipeline-core` เพื่อให้ทั้ง `api` และ `web` ใช้ชุดเดียวกัน) ด้วย YAML ดังนี้:

```yaml
stages:
  - sast
  - sca
  - secrets
  - scan
  - report

semgrep-sast:
  stage: sast
  image: returntocorp/semgrep:latest
  allow_failure: true
  script:
    - semgrep --config=auto --json -o semgrep.json .
    - |
      python3 -c '
      import json, html
      data = json.load(open("semgrep.json"))
      rows = []
      for r in data.get("results", []):
          sev = html.escape(str(r.get("extra", {}).get("severity", "INFO")))
          path = html.escape(str(r.get("path", "")))
          line = r.get("start", {}).get("line", "")
          rule = html.escape(str(r.get("check_id", "")))
          msg = html.escape(str(r.get("extra", {}).get("message", "")))
          rows.append(f"<tr><td><b>{sev}</b></td><td><code>{path}:{line}</code></td><td><code>{rule}</code><br>{msg}</td></tr>")
      body = "".join(rows) or "<tr><td colspan=3>No findings</td></tr>"
      open("semgrep-report.html", "w").write(f"""<!doctype html><html><head><meta charset="utf-8"><style>
      body{{font-family:sans-serif;padding:20px}} table{{border-collapse:collapse;width:100%}}
      th,td{{border:1px solid #ddd;padding:8px;text-align:left;vertical-align:top}} th{{background:#f4f4f4}}
      </style></head><body><h2>Semgrep SAST Report ({len(rows)} findings)</h2>
      <table><thead><tr><th>Severity</th><th>Location</th><th>Rule &amp; Message</th></tr></thead><tbody>{body}</tbody></table></body></html>""")
      '
  artifacts:
    paths:
      - semgrep.json
      - semgrep-report.html

trivy-fs:
  stage: sca
  image:
    name: aquasec/trivy:latest
    entrypoint: [""]
  allow_failure: true
  script:
    - trivy fs --cache-dir /workspace/.trivy-cache --scanners vuln,misconfig --format json --output trivy-report.json .
    - trivy fs --cache-dir /workspace/.trivy-cache --skip-db-update --scanners vuln,misconfig --format template --template "@/contrib/html.tpl" --output trivy-report.html .
    - rm -rf /workspace/.trivy-cache
  artifacts:
    paths:
      - trivy-report.json
      - trivy-report.html

gitleaks-secrets:
  stage: secrets
  image:
    name: zricethezav/gitleaks:latest
    entrypoint: [""]
  allow_failure: true
  script:
    - gitleaks detect --source . --report-format json --report-path gitleaks-report.json --exit-code 0
  artifacts:
    paths:
      - gitleaks-report.json

gitleaks-html:
  stage: report
  image: returntocorp/semgrep:latest
  allow_failure: true
  script:
    - |
      python3 -c '
      import json, html, os
      items = json.load(open("gitleaks-report.json")) if os.path.exists("gitleaks-report.json") else []
      rows = []
      for i in items:
          rule = html.escape(str(i.get("RuleID", "")))
          desc = html.escape(str(i.get("Description", "")))
          path = html.escape(str(i.get("File", "")))
          line = i.get("StartLine", "")
          commit = html.escape(str(i.get("Commit", ""))[:10])
          rows.append(f"<tr><td><code>{rule}</code><br>{desc}</td><td><code>{path}:{line}</code></td><td><code>{commit}</code></td></tr>")
      body = "".join(rows) or "<tr><td colspan=3>No secrets detected</td></tr>"
      open("gitleaks-report.html", "w").write(f"""<!doctype html><html><head><meta charset="utf-8"><style>
      body{{font-family:sans-serif;padding:20px}} table{{border-collapse:collapse;width:100%}}
      th,td{{border:1px solid #ddd;padding:8px;text-align:left;vertical-align:top}} th{{background:#f4f4f4}}
      </style></head><body><h2>Gitleaks Secret Scan Report ({len(rows)} findings)</h2>
      <table><thead><tr><th>Rule</th><th>File</th><th>Commit</th></tr></thead><tbody>{body}</tbody></table></body></html>""")
      '
  artifacts:
    paths:
      - gitleaks-report.html

sonarqube-scan:
  stage: scan
  image:
    name: sonarsource/sonar-scanner-cli:latest
    entrypoint: [""]
  variables:
    SONAR_USER_HOME: "/workspace/.sonar"
  script:
    - SAFE_BRANCH=$(echo "${CI_COMMIT_BRANCH:-main}" | tr -cs 'a-zA-Z0-9._-' '-' | sed 's/^-//;s/-$//')
    - PROJECT_SLUG="${SONAR_PROJECT_PREFIX:-${CI_PROJECT_PATH_SLUG:-my-app}}"
    - PROJECT_LABEL="${SONAR_PROJECT_PREFIX:-${CI_PROJECT_NAME:-my-app}}"
    - PROJECT_KEY="${PROJECT_SLUG}-${SAFE_BRANCH}"
    - echo "${PROJECT_KEY}" > .sonar-project-key
    - sonar-scanner -Dsonar.projectKey="${PROJECT_KEY}" -Dsonar.projectName="${PROJECT_LABEL} (${CI_COMMIT_BRANCH:-main})" -Dsonar.sources=. -Dsonar.host.url="${SONAR_HOST_URL}"
  after_script:
    - rm -rf /workspace/.sonar

sonarqube-export:
  stage: report
  image:
    name: python:3.12-alpine
    entrypoint: [""]
  script:
    - |
      python3 - <<'PY'
      import base64, html, json, os, re, time, urllib.parse, urllib.request

      host = os.environ.get("SONAR_HOST_URL", "http://sonarqube:9000").rstrip("/")
      token = os.environ["SONAR_TOKEN"]
      if os.path.exists(".sonar-project-key"):
          project_key = open(".sonar-project-key", encoding="utf-8").read().strip()
      else:
          prefix = os.environ.get("SONAR_PROJECT_PREFIX") or os.environ.get("CI_PROJECT_PATH_SLUG") or "my-app"
          safe_branch = re.sub(r"[^a-zA-Z0-9._-]+", "-", os.environ.get("CI_COMMIT_BRANCH", "main")).strip("-")
          project_key = f"{prefix}-{safe_branch}"
      auth = base64.b64encode(f"{token}:".encode("utf-8")).decode("ascii")  # SonarQube user token ใช้ Basic auth (token เป็น username, password ว่าง)
      headers = {"Authorization": f"Basic {auth}"}

      def fetch_json(path):
          req = urllib.request.Request(f"{host}{path}", headers=headers)
          with urllib.request.urlopen(req, timeout=30) as resp:
              return json.loads(resp.read().decode("utf-8"))

      # 1) รอ Compute Engine ประมวลผลเสร็จจาก .scannerwork/report-task.txt
      task_id = None
      report_task = ".scannerwork/report-task.txt"
      if os.path.exists(report_task):
          with open(report_task, encoding="utf-8") as f:
              for line in f:
                  if line.startswith("ceTaskId="):
                      task_id = line.split("=", 1)[1].strip()
                      break
      if task_id:
          for _ in range(60):
              status = fetch_json(f"/api/ce/task?id={urllib.parse.quote(task_id)}").get("task", {}).get("status")
              if status == "SUCCESS":
                  break
              if status in ("FAILED", "CANCELED"):
                  raise SystemExit(f"SonarQube CE task ended with status: {status}")
              time.sleep(2)

      # 2) ดึง Issues ทุกหน้า, Hotspots, Measures และ Quality Gate
      q_key = urllib.parse.quote(project_key)
      issues, page = [], 1
      while True:
          data = fetch_json(f"/api/issues/search?components={q_key}&ps=500&p={page}")
          batch = data.get("issues", [])
          issues.extend(batch)
          if len(issues) >= data.get("paging", {}).get("total", 0) or not batch:
              break
          page += 1

      hotspots = fetch_json(f"/api/hotspots/search?project={q_key}&ps=500").get("hotspots", [])
      measures = fetch_json(f"/api/measures/component?component={q_key}&metricKeys=bugs,vulnerabilities,code_smells,security_hotspots,coverage,duplicated_lines_density")
      qgate = fetch_json(f"/api/qualitygates/project_status?projectKey={q_key}").get("projectStatus", {})

      payload = {
          "projectKey": project_key,
          "qualityGate": qgate,
          "measures": measures.get("component", {}).get("measures", []),
          "issues": issues,
          "hotspots": hotspots,
      }
      with open("sonarqube-issues.json", "w", encoding="utf-8") as f:
          json.dump(payload, f, indent=2)

      # 3) สร้างรายงาน HTML (escape HTML ทุกค่า และไม่พิมพ์ SONAR_TOKEN)
      rows = []
      for i in issues:
          rows.append(
              f"<tr><td>{html.escape(str(i.get('severity','')))}</td>"
              f"<td>{html.escape(str(i.get('type','')))}</td>"
              f"<td>{html.escape(str(i.get('rule','')))}</td>"
              f"<td>{html.escape(str(i.get('component','')))}:{html.escape(str(i.get('line','')))}</td>"
              f"<td>{html.escape(str(i.get('message','')))}</td></tr>"
          )
      html_doc = (
          "<!doctype html><meta charset='utf-8'><title>SonarQube Report</title>"
          f"<h1>SonarQube Report: {html.escape(project_key)}</h1>"
          f"<p>Quality Gate: <strong>{html.escape(str(qgate.get('status','UNKNOWN')))}</strong> "
          f"| Issues: {len(issues)} | Hotspots: {len(hotspots)}</p>"
          "<table border='1' cellspacing='0' cellpadding='6'>"
          "<thead><tr><th>Severity</th><th>Type</th><th>Rule</th><th>Location</th><th>Message</th></tr></thead>"
          f"<tbody>{''.join(rows)}</tbody></table>"
      )
      with open("sonarqube-report.html", "w", encoding="utf-8") as f:
          f.write(html_doc)
      print(f"Exported {len(issues)} issues and {len(hotspots)} hotspots.")
      PY
  artifacts:
    paths:
      - sonarqube-issues.json
      - sonarqube-report.html
```

### 2. Default System Policy (`system_policies` row `key = 'default'`)
Seed ตอน API startup (เฉพาะเมื่อยังไม่มี row `key = 'default'` — ห้ามทับค่าที่แอดมินเคยบันทึกไว้แล้ว):
- **Image Allowlist:**
  ```
  returntocorp/semgrep:*
  aquasec/trivy:*
  zricethezav/gitleaks:*
  sonarsource/sonar-scanner-cli:*
  python:3.12-alpine
  ```
- **Egress Allowlist:**
  ```
  .semgrep.dev
  mirror.gcr.io
  ```
  *(และซิงก์ต่อไปยัง Squid dynamic file ผ่าน `syncEgressAllowlistFromDb` ตาม flow เดิม)*

### 3. จุดฝั่ง Web UI และเอกสารที่ต้องปรับให้สอดคล้อง
- อัปเดต `NEW_TEMPLATE_STARTER` ใน `apps/web/src/app/templates/page.tsx` และ/หรือ `DEFAULT_OVERRIDE_YAML` ใน `apps/web/src/app/scans/new/page.tsx` (ตามการตัดสินใจในข้อด้านล่าง)
- อัปเดต `apps/web/content/USER_GUIDE.md` อธิบาย Default Template และ Default Image/Egress Allowlists ที่ระบบสร้างให้อัตโนมัติตอน Deploy ครั้งแรก

---

## แนวทางและข้อควรพิจารณา (Design Notes)
1. **Idempotent Startup Seed ใน `apps/api/src/server.ts` (ก่อน `syncEgressAllowlistFromDb`)**:
   - **Policy Seed:** ใช้ `onConflictDoNothing` บน `system_policies.key = 'default'` — ปลอดภัย 100% ไม่ทับค่าที่แอดมินตั้งไว้แล้ว และไม่มี race condition หาก API รันหลาย instance
   - **Template Seed:** Seed เมื่อยังไม่มี template ในระบบ (หรือเฉพาะครั้งแรกตอนตาราง `templates` ว่าง และยังไม่เคย seed) — ระวังเรื่องหากแอดมินตั้งใจลบ template ทั้งหมดออกไม่ควรคืนชีพทุกครั้งที่ restart (ควรเช็กว่า seed เฉพาะตอน fresh install เช่น ผูกกับเงื่อนไข `system_policies` ยังไม่มี row `'default'` หรือมี record แยกชัดเจน)
2. **Egress Allowlist กับ `DEFAULT_EGRESS_DOMAINS` เดิม:**
   - ใน `apps/api/src/services/egress-allowlist.ts` เดิมมี `DEFAULT_EGRESS_DOMAINS` 6 โดเมน (`.semgrep.dev`, `.aquasecurity.github.io`, `ghcr.io`, `pkg-containers.githubusercontent.com`, `mirror.gcr.io`, `registry.npmjs.org`) เป็น fallback เวลา DB ว่าง
   - เมื่อ seed `system_policies.egressAllowlist = ['.semgrep.dev', 'mirror.gcr.io']` ลง DB แล้ว Squid จะใช้ 2 โดเมนนี้ตรงตามที่ผู้ใช้ระบุ (เข้มงวดขึ้นและปลอดภัยกว่าเดิม เพราะ Trivy v0.50+ ใช้ `mirror.gcr.io` เป็น default DB registry อยู่แล้ว; หากต้องการเพิ่มโดเมนอื่น แอดมินเพิ่มเองได้ใน `/settings`) — ควรตรวจ `DEFAULT_EGRESS_DOMAINS` ให้สอดคล้องด้วย
3. **ความเชื่อมโยงกับ [014](./014-pipeline-template-gitleaks-html-lighter-image.md):**
   - YAML ด้านบน `gitleaks-html` ยังใช้ `returntocorp/semgrep:latest` ตามที่ผู้ใช้ส่งมา — หากต้องการให้เปลี่ยนเป็น `python:3.12-alpine` พร้อมกันเลยหรือแยกทำใน 014 ให้ยืนยันตอนเริ่มทำข้อนี้
4. **ความปลอดภัย (Scanner Safety):**
   - งานนี้แตะ Default Image Allowlist และ Egress Allowlist ตามคำสั่งตรงของผู้ใช้ โดยไม่ลดระดับความปลอดภัยของ Job Container หรือ `docker-proxy` และยังต้องตรวจสอบให้ Default Template ผ่าน `parseGitLabCI` + `validatePipelinePolicy` ด้วย Default Policy เอง (เขียน unit test ยืนยัน)

---

## ขนาดงาน & การคาดการณ์เวลา
- **S–M** — เสร็จภายใน 1 session + รอตรวจรับ
- **สิ่งที่อาจยืด:**
  - รอทดสอบ verify กับ DB สะอาด / existing DB ว่าไม่ทับค่าเดิมและไม่คืนชีพหลังลบ
  - รอ rebuild `api` + `web` Docker containers และตรวจหน้า `/templates` กับ `/settings` บนเบราว์เซอร์จริง

---

## เกณฑ์เสร็จ (Acceptance Criteria)
- [ ] Unit tests (TDD):
  - Default Template YAML ผ่าน `parseGitLabCI` และผ่าน `validatePipelinePolicy` เมื่อใช้ Default Image Allowlist
  - Startup seed สร้าง Default Template และ `system_policies` (`key = 'default'`) บน DB ว่างได้ถูกต้อง
  - Startup seed ไม่ทับค่า `system_policies` ที่แอดมินแก้ไขไว้แล้ว และไม่สร้าง Default Template ซ้ำเมื่อ restart
  - Egress Allowlist ที่ seed แล้วซิงก์ลงไฟล์ dynamic ของ Squid ได้ถูกต้อง
- [ ] `npm test` และ `npm run typecheck` ผ่าน 0 errors
- [ ] Rebuild `api` / `web` ผ่าน Docker Compose แล้วตรวจ HTTP + UI จริงที่ `/templates` และ `/settings` (desktop & ~375px)
- [ ] อัปเดต `apps/web/content/USER_GUIDE.md` ให้สอดคล้อง
