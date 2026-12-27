import { systemPolicies, templates, type Database } from '@scanner/db';

const DEFAULT_POLICY_KEY = 'default';

export const DEFAULT_TEMPLATE_FOLDER = '/default';
export const DEFAULT_TEMPLATE_NAME = 'default-security-pipeline.yml';

export const DEFAULT_IMAGE_ALLOWLIST: readonly string[] = [
  'returntocorp/semgrep:*',
  'aquasec/trivy:*',
  'zricethezav/gitleaks:*',
  'sonarsource/sonar-scanner-cli:*',
  'python:3.12-alpine',
];

export const DEFAULT_EGRESS_ALLOWLIST: readonly string[] = [
  '.semgrep.dev',
  'mirror.gcr.io',
];

export const DEFAULT_PIPELINE_YAML = `stages:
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
  image:
    name: python:3.12-alpine
    entrypoint: [""]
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
    - SAFE_BRANCH=$(echo "\${CI_COMMIT_BRANCH:-main}" | tr -cs 'a-zA-Z0-9._-' '-' | sed 's/^-//;s/-$//')
    - PROJECT_SLUG="\${SONAR_PROJECT_PREFIX:-\${CI_PROJECT_PATH_SLUG:-my-app}}"
    - PROJECT_LABEL="\${SONAR_PROJECT_PREFIX:-\${CI_PROJECT_NAME:-my-app}}"
    - PROJECT_KEY="\${PROJECT_SLUG}-\${SAFE_BRANCH}"
    - echo "\${PROJECT_KEY}" > .sonar-project-key
    - sonar-scanner -Dsonar.projectKey="\${PROJECT_KEY}" -Dsonar.projectName="\${PROJECT_LABEL} (\${CI_COMMIT_BRANCH:-main})" -Dsonar.sources=. -Dsonar.host.url="\${SONAR_HOST_URL}"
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
      import base64, html, json, os, re, sys, time, urllib.parse, urllib.request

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

      # 2) อ่าน Measures และ Quality Gate ก่อน เพื่อใช้เป็นจำนวนที่คาดหวัง (Measures พร้อมก่อนดัชนีค้นหา Issue)
      q_key = urllib.parse.quote(project_key)
      measures = fetch_json(f"/api/measures/component?component={q_key}&metricKeys=bugs,vulnerabilities,code_smells,security_hotspots,coverage,duplicated_lines_density")
      qgate = fetch_json(f"/api/qualitygates/project_status?projectKey={q_key}").get("projectStatus", {})
      measure_map = {m.get("metric"): m.get("value") for m in measures.get("component", {}).get("measures", [])}

      def to_int(value):
          try:
              return int(float(value))
          except (TypeError, ValueError):
              return 0

      # Code Smells เป็นเรื่องคุณภาพโค้ด และมักมีจำนวนมากจนชนเพดาน 10,000 ของ SonarQube จึงข้ามเป็นค่าเริ่มต้น
      # เปิดได้ด้วย SONAR_INCLUDE_CODE_SMELLS=true
      include_smells = os.environ.get("SONAR_INCLUDE_CODE_SMELLS", "false").strip().lower() in ("1", "true", "yes")
      issue_types = ("BUG", "VULNERABILITY", "CODE_SMELL") if include_smells else ("BUG", "VULNERABILITY")
      expected_issues = sum(to_int(measure_map.get(k)) for k in (("bugs", "vulnerabilities", "code_smells") if include_smells else ("bugs", "vulnerabilities")))
      expected_hotspots = to_int(measure_map.get("security_hotspots"))

      # 3) รอให้ดัชนีค้นหา (Elasticsearch) ตามทัน Measures — โปรเจกต์ใหญ่ CE จบแล้วแต่ /api/issues/search ยังคืนค่าว่างได้
      def issue_total():
          return fetch_json(f"/api/issues/search?components={q_key}&resolved=false&types={','.join(issue_types)}&ps=1").get("paging", {}).get("total", 0)

      def hotspot_total():
          return fetch_json(f"/api/hotspots/search?project={q_key}&status=TO_REVIEW&ps=1").get("paging", {}).get("total", 0)

      index_wait_sec = int(os.environ.get("SONAR_INDEX_WAIT_SEC", "600"))
      deadline = time.time() + index_wait_sec
      while True:
          got_issues, got_hotspots = issue_total(), hotspot_total()
          if got_issues >= expected_issues and got_hotspots >= expected_hotspots:
              break
          if time.time() >= deadline:
              print(f"WARNING: index not caught up after {index_wait_sec}s (issues {got_issues}/{expected_issues}, hotspots {got_hotspots}/{expected_hotspots}); exporting what is available", file=sys.stderr)
              break
          print(f"Waiting for SonarQube index: issues {got_issues}/{expected_issues}, hotspots {got_hotspots}/{expected_hotspots}")
          time.sleep(15)

      # 4) ดึงเฉพาะ Issue ที่ยังไม่ถูกแก้ (resolved=false) แยกตาม severity x type เพื่อเลี่ยงเพดาน 10,000 ผลลัพธ์ของ SonarQube
      issues, seen_keys = [], set()
      for sev in ("BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"):
          for typ in issue_types:
              page = 1
              while page <= 20:
                  data = fetch_json(f"/api/issues/search?components={q_key}&resolved=false&severities={sev}&types={typ}&ps=500&p={page}")
                  batch = data.get("issues", [])
                  for item in batch:
                      if item.get("key") not in seen_keys:
                          seen_keys.add(item.get("key"))
                          issues.append(item)
                  total = data.get("paging", {}).get("total", 0)
                  if not batch or page * 500 >= total:
                      break
                  page += 1
              if page >= 20 and total > 10000:
                  print(f"WARNING: {sev}/{typ} has {total} issues; SonarQube returns at most 10000 per query, the rest are not exported", file=sys.stderr)

      # 5) ดึง Security Hotspots ที่ยังรอ Review ทุกหน้า
      hotspots, page = [], 1
      while page <= 20:
          data = fetch_json(f"/api/hotspots/search?project={q_key}&status=TO_REVIEW&ps=500&p={page}")
          batch = data.get("hotspots", [])
          hotspots.extend(batch)
          if not batch or page * 500 >= data.get("paging", {}).get("total", 0):
              break
          page += 1
      print(f"SonarQube reports {expected_issues} open issues (types: {','.join(issue_types)}) / {expected_hotspots} hotspots; exported {len(issues)} / {len(hotspots)}")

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
      # Security Hotspots: เรียงตามความน่าจะเป็น (HIGH ก่อน) แล้วแสดงเป็นตารางแยกใต้ตาราง Issues
      prob_rank = {"HIGH": 0, "MEDIUM": 1, "LOW": 2}
      hotspot_rows = []
      for h in sorted(hotspots, key=lambda x: prob_rank.get(str(x.get("vulnerabilityProbability", "")).upper(), 3)):
          hotspot_rows.append(
              f"<tr><td>{html.escape(str(h.get('vulnerabilityProbability','')))}</td>"
              f"<td>{html.escape(str(h.get('securityCategory','')))}</td>"
              f"<td>{html.escape(str(h.get('ruleKey','')))}</td>"
              f"<td>{html.escape(str(h.get('component','')))}:{html.escape(str(h.get('line','')))}</td>"
              f"<td>{html.escape(str(h.get('message','')))}</td></tr>"
          )
      html_doc = (
          "<!doctype html><meta charset='utf-8'><title>SonarQube Report</title>"
          f"<h1>SonarQube Report: {html.escape(project_key)}</h1>"
          f"<p>Quality Gate: <strong>{html.escape(str(qgate.get('status','UNKNOWN')))}</strong> "
          f"| Issues: {len(issues)} | Hotspots: {len(hotspots)}</p>"
          "<table border='1' cellspacing='0' cellpadding='6'>"
          "<thead><tr><th>Severity</th><th>Type</th><th>Rule</th><th>Location</th><th>Message</th></tr></thead>"
          f"<tbody>{''.join(rows)}</tbody></table>"
          f"<h2>Security Hotspots ({len(hotspots)})</h2>"
          "<table border='1' cellspacing='0' cellpadding='6'>"
          "<thead><tr><th>Probability</th><th>Category</th><th>Rule</th><th>Location</th><th>Message</th></tr></thead>"
          f"<tbody>{''.join(hotspot_rows)}</tbody></table>"
      )
      with open("sonarqube-report.html", "w", encoding="utf-8") as f:
          f.write(html_doc)
      print(f"Exported {len(issues)} issues and {len(hotspots)} hotspots.")
      PY
  artifacts:
    paths:
      - sonarqube-issues.json
      - sonarqube-report.html
`;

export interface SeedResult {
  policySeeded: boolean;
  templateSeeded: boolean;
}

export async function seedDefaultSystemData(
  db: Database,
  log?: { info: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void },
): Promise<SeedResult> {
  const insertedPolicy = await db
    .insert(systemPolicies)
    .values({
      key: DEFAULT_POLICY_KEY,
      imageAllowlist: [...DEFAULT_IMAGE_ALLOWLIST],
      egressAllowlist: [...DEFAULT_EGRESS_ALLOWLIST],
      resourceLimits: {},
      defectdojoConfig: {},
    })
    .onConflictDoNothing({ target: systemPolicies.key })
    .returning({ id: systemPolicies.id });

  const policySeeded = insertedPolicy.length > 0;
  let templateSeeded = false;

  // Seed default pipeline template only on fresh install (when default policy row was just created)
  // so deleting the default template later will not resurrect it on API restart.
  if (policySeeded) {
    const existingTemplates = await db
      .select({ id: templates.id })
      .from(templates)
      .limit(1);

    if (existingTemplates.length === 0) {
      await db
        .insert(templates)
        .values({
          folderPath: DEFAULT_TEMPLATE_FOLDER,
          name: DEFAULT_TEMPLATE_NAME,
          yamlContent: DEFAULT_PIPELINE_YAML,
        })
        .returning({ id: templates.id });
      templateSeeded = true;
    }
  }

  if (policySeeded || templateSeeded) {
    log?.info(
      { policySeeded, templateSeeded, defaultTemplate: `${DEFAULT_TEMPLATE_FOLDER}/${DEFAULT_TEMPLATE_NAME}` },
      'Seeded default system policy and/or pipeline template',
    );
  }

  return { policySeeded, templateSeeded };
}
