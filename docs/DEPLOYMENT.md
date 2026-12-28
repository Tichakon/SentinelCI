# คู่มือการติดตั้งและ Deploy (SentinelCI)

เอกสารนี้สำหรับทีมผู้ดูแลระบบที่จะติดตั้งและนำ SentinelCI ขึ้นใช้งานจริงบนเซิร์ฟเวอร์ ถ้าต้องการคู่มือการใช้งานสำหรับผู้ใช้ปลายทาง ให้ดูที่หน้า `/guide` ในเว็บแอป (ไฟล์ `apps/web/content/USER_GUIDE.md`)

---

## 1. ภาพรวมระบบ

ระบบทั้งหมดรันเป็น Docker Compose ประกอบด้วยบริการต่อไปนี้

| บริการ | หน้าที่ | พอร์ตบน Host (ค่าเริ่มต้น) |
|---|---|---|
| `web` | หน้าเว็บ Next.js | `3010` (แมปจาก 3000 ใน container) |
| `api` | REST API + SSE Live Logs (Fastify) | `4000` |
| `worker` | BullMQ Worker รันงานสแกนใน Job Container | ไม่เปิด |
| `postgres` | ฐานข้อมูล PostgreSQL 16 | ไม่เปิด |
| `redis` | คิวงานและ Pub/Sub ของ Live Logs | ไม่เปิด |
| `docker-proxy` | Docker Socket Proxy (ให้ worker คุย Docker โดยจำกัดสิทธิ์) | ไม่เปิด |
| `egress-proxy` | Squid Allowlist Proxy ควบคุมโดเมนที่งานสแกนออกไปได้ | ไม่เปิด |

Profile เสริมสำหรับทดสอบบนเครื่องเดียว (ไม่ใช้ใน Production):
- `dev-dojo` เปิด DefectDojo ในเครื่อง (พอร์ต `8081`)
- `dev-sonar` เปิด SonarQube Community ในเครื่อง (พอร์ต `9000`)
- `dev-mail` เปิด Mailpit กล่องอีเมลสำหรับทดสอบการแจ้งเตือน (พอร์ต `8025` เฉพาะเครื่องตัวเอง) ดูหัวข้อ "ทดสอบการแจ้งเตือนทางอีเมล"

Production ควรใช้ DefectDojo และ SonarQube ที่มีอยู่แล้วบนเซิร์ฟเวอร์อื่น และตั้งค่า URL ผ่าน `.env`

---

## 2. ความต้องการของระบบ

- **ระบบปฏิบัติการ:** Linux (แนะนำ Ubuntu 22.04/24.04 หรือ Debian 12) เพราะ `docker-proxy` ต้องเข้าถึง `/var/run/docker.sock` โดยตรง การรันบน Docker Desktop ของ Windows/macOS ใช้ได้เฉพาะเพื่อทดสอบ
- **Docker Engine** 24 ขึ้นไป และ **Docker Compose v2** (คำสั่ง `docker compose`)
- **Git**
- **ทรัพยากรขั้นต่ำ (ประมาณการ):** CPU 4 คอร์, RAM 8 GB, พื้นที่ดิสก์ 40 GB ขึ้นไป (งานสแกนและ Artifact ใช้พื้นที่เพิ่มตามการใช้งาน)
- **พอร์ตที่ต้องเปิดจากภายนอก:** `80`/`443` (ผ่าน Reverse Proxy) เท่านั้น ส่วนพอร์ตอื่นควรปิดหรือจำกัดเฉพาะเครือข่ายภายใน

ตรวจสอบเวอร์ชันก่อนเริ่ม

```bash
docker --version
docker compose version
git --version
```

---

## 3. ดึงโค้ดลงเซิร์ฟเวอร์

```bash
git clone https://github.com/Tichakon/SentinelCI.git security
cd security
```

> clone ลงโฟลเดอร์ชื่อใดก็ได้ Docker ใช้ชื่อโฟลเดอร์นำหน้าชื่อ network/volume และ worker ใช้ชื่อเดียวกันนั้นให้เอง
> แต่ถ้าเปลี่ยนชื่อโฟลเดอร์หลังติดตั้งแล้ว Docker จะเริ่มฐานข้อมูลใหม่ที่ว่างเปล่า (ข้อมูลเดิมยังอยู่ใน volume ชื่อเก่า) ให้ตั้ง `COMPOSE_PROJECT_NAME` ใน `.env` เป็นชื่อเดิม

---

## 4. ตั้งค่าไฟล์ `.env`

Docker Compose อ่านไฟล์ `.env` ที่รากโปรเจกต์โดยอัตโนมัติ เริ่มจากคัดลอกตัวอย่างก่อน

```bash
cp .env.example .env
```

ตัวแปรที่ **ต้องเปลี่ยนก่อน Production** (ค่าในตัวอย่างและค่าเริ่มต้นใน `docker-compose.yml` เป็นค่าสำหรับทดสอบเท่านั้น)

| ตัวแปร | ความหมาย | วิธีสร้าง/ตั้งค่า |
|---|---|---|
| `VAULT_MASTER_KEY` | คีย์หลักของ Credential Vault (AES-256-GCM) ใช้เข้ารหัส Git PAT/SSH Key | `openssl rand -hex 32` ถ้ามีข้อมูลแล้วห้ามแก้ค่าตรง ๆ ให้ทำตามหัวข้อ "เปลี่ยน `VAULT_MASTER_KEY`" |
| `JWT_SECRET` | คีย์ลงนาม JWT (อย่างน้อย 32 ตัวอักษร) | `openssl rand -hex 32` เปลี่ยนได้ทุกเมื่อ ทุกคนต้องเข้าสู่ระบบใหม่หนึ่งครั้ง |
| `POSTGRES_PASSWORD` | รหัสผ่าน PostgreSQL | ตั้งรหัสที่เดายาก และอัปเดต `DATABASE_URL` ให้ตรงกัน |
| `DATABASE_URL` | ใช้โดยเครื่องมือภายนอกและสคริปต์ที่รันบนโฮสต์ | ต้องตรงกับ `POSTGRES_*` |

> `api` และ `worker` **จะไม่เริ่มทำงาน** ถ้า `VAULT_MASTER_KEY` หรือ `JWT_SECRET` (เฉพาะ `api`) ว่าง หรือยังเป็นค่าที่เผยแพร่ใน repo นี้ ดูสาเหตุได้จาก `docker compose logs api worker`

ตัวแปรที่ต้องตั้งตามสภาพแวดล้อม

| ตัวแปร | ค่าเริ่มต้น | คำอธิบาย |
|---|---|---|
| `WEB_PORT` | `3010` | พอร์ต Host ของหน้าเว็บ |
| `NEXT_PUBLIC_API_URL` | `http://localhost:4000` | URL ที่ **เบราว์เซอร์ผู้ใช้** เรียก API ได้ เช่น `https://api.example.com` ค่านี้ถูกฝังตอน build ของ `web` ต้อง build ใหม่ทุกครั้งที่เปลี่ยน |
| `DEFECTDOJO_URL` | ว่าง | URL ของ DefectDojo สำหรับ API ที่ใช้ส่งผลสแกน เช่น `https://dojo.example.com` |
| `DEFECTDOJO_API_TOKEN` | ว่าง | API Token ของ DefectDojo (เป็นความลับ ห้าม commit) |
| `DEFECTDOJO_PUBLIC_URL` | `http://localhost:8081` | URL ที่ผู้ใช้เปิดดู DefectDojo ได้ ใช้สร้างลิงก์ในหน้าเว็บ |
| `SONARQUBE_PUBLIC_URL` | `http://localhost:9000` | URL ที่ผู้ใช้เปิดดู SonarQube ได้ |
| `EGRESS_INTERNAL_HOSTS` | ว่าง | ชื่อ host ภายในองค์กร (IP วง Private) ที่งานสแกนเข้าถึงได้บนพอร์ต `80`/`443` คั่นด้วยจุลภาค รับเฉพาะชื่อเต็ม (ไม่รับ IP และ wildcard) เช่น SonarQube หรือ Registry ภายใน **งานสแกนทุกงานเข้าถึง host เหล่านี้ได้** ใส่เท่าที่จำเป็น (DefectDojo ไม่ต้องใส่) แก้แล้วให้รัน `docker compose up -d egress-proxy` ถ้า IP ของ host อยู่ในช่วงเดียวกับ Docker network (เช่น `172.18.0.0/16`) ต้องตั้ง `default-address-pools` ใน `daemon.json` |
| `ALLOW_REGISTRATION` | `false` | เปิดให้สมัครสมาชิกเองหรือไม่ บัญชีแรกของระบบสมัครได้เสมอและเป็น `admin` จึงควรสมัครทันทีหลังติดตั้ง จากนั้นให้ admin สร้างบัญชีอื่น |
| `TRUST_PROXY` | ว่าง | IP หรือช่วง IP ของ Reverse Proxy คั่นด้วยจุลภาค ใช้หา IP จริงของผู้ใช้เพื่อจำกัดการเข้าสู่ระบบ ดูหัวข้อ 8 |
| `ALLOW_INSECURE_DEFAULTS` | `false` | ยอมให้ใช้ค่าลับที่เผยแพร่ใน repo ใช้เฉพาะเครื่องทดลองที่ไม่มีข้อมูลจริง |
| `WORKER_CONCURRENCY` | `2` | จำนวนงานสแกนที่เครื่องรันพร้อมกันได้สูงสุด ปรับตาม CPU/RAM ช่อง **Max Concurrent** ใน `/settings` ลดค่าได้แต่เพิ่มเกินนี้ไม่ได้ |
| `WEB_PUBLIC_URL` | `http://localhost:3010` | URL ที่ผู้ใช้เปิดหน้าเว็บ ใช้สร้างลิงก์ในข้อความแจ้งเตือน |
| `NOTIFY_INTERNAL_HOSTS` | ว่าง | host ภายในองค์กรที่การแจ้งเตือนส่งไปได้ (IP วง Private และ `http` ได้) คั่นด้วยจุลภาค รับเฉพาะชื่อเต็ม **เจ้าของโปรเจกต์ทุกคนส่งข้อความไปที่ host เหล่านี้ได้** |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | ว่าง / `587` / `false` | เซิร์ฟเวอร์อีเมลสำหรับแจ้งเตือน ถ้าไม่ตั้ง `SMTP_HOST` ช่องทางอีเมลจะใช้ไม่ได้ ถ้าตั้งต้องมี `SMTP_FROM` ใช้ `SMTP_SECURE=true` กับพอร์ต `465` เมื่อมี `SMTP_USER` ระบบบังคับเข้ารหัสการเชื่อมต่อ |
| `NOTIFY_EMAIL_DOMAINS` | ว่าง | จำกัดโดเมนของผู้รับอีเมล คั่นด้วยจุลภาค ว่างคือส่งได้ทุกโดเมน ควรตั้งถ้าใช้ภายในองค์กร |
| `WORKSPACE_ORPHAN_MAX_AGE_HOURS` | `6` | อายุขั้นต่ำ (ชั่วโมง) ของโฟลเดอร์ `scanner-ws-*` ที่ค้างก่อนถูก worker กวาดทิ้งในรอบรายชั่วโมง (ตอน worker เริ่มระบบจะกวาดทันทีเฉพาะสแกนที่ไม่ได้อยู่สถานะ `running`/`queued`) |
| `ARTIFACT_RETENTION_DAYS` | `0` | จำนวนวันเก็บไฟล์ Artifacts ใต้ `/app/artifacts/<scanId>/` (`0` = ไม่ลบอัตโนมัติ); เมื่อเปิดใช้งาน ระบบจะ **ไม่ลบ** ผลสแกนล่าสุดที่สำเร็จของแต่ละโปรเจกต์ และไม่ลบงานที่กำลังรันอยู่ |
| `JOB_NETWORK_NAME` | `<ชื่อโปรเจกต์>_scanner_jobs` | ชื่อ Docker network ที่ Job Container ใช้ (แยกออกจาก `scanner_internal` ที่มี `docker-proxy`/DB/Redis) ปกติไม่ต้องตั้ง |
| `WORKSPACE_VOLUME_NAME` | `<ชื่อโปรเจกต์>_scanner_workspaces` | ชื่อ Docker volume ของ workspace ปกติไม่ต้องตั้ง |
| `TRIVY_DB_VOLUME_NAME` | `<ชื่อโปรเจกต์>_trivy_db` | ชื่อ Docker volume ของฐานข้อมูลช่องโหว่ Trivy ปกติไม่ต้องตั้ง |
| `TRIVY_DB_IMAGE` | `aquasec/trivy:latest` | image ที่ worker ใช้อัปเดตฐานข้อมูล Trivy ถ้าล็อกเวอร์ชันใน template ให้ตั้งเป็นเวอร์ชันเดียวกัน |
| `DD_*`, `DEFECTDOJO_PORT` | ค่าทดสอบ | ใช้เฉพาะ profile `dev-dojo` |
| `SONARQUBE_PORT` | `9000` | ใช้เฉพาะ profile `dev-sonar` |

ชื่อโปรเจกต์ Compose คือชื่อโฟลเดอร์ (ถ้าไม่ได้ตั้งค่าเอง) ตรวจด้วยคำสั่ง

```bash
docker compose config --format json | grep '"name"' | head -1
```

ถ้าเคยตั้ง `JOB_NETWORK_NAME` / `WORKSPACE_VOLUME_NAME` ไว้ใน `.env` ใช้ต่อได้ หรือจะลบออกก็ได้

> **หมายเหตุ:** `.env.example` ยังมี `DEFECTDOJO_URL=http://localhost:8080` ซึ่งไม่ตรงกับพอร์ตของ profile `dev-dojo` (`8081`) และ `SONAR_HOST_URL` ไม่ได้ถูกส่งผ่าน `docker-compose.yml` ค่า URL จริงของ SonarQube ที่ worker ใช้คือ `SONARQUBE_PUBLIC_URL` ควรตรวจค่าให้ตรงกับระบบจริงก่อนใช้งาน

---

## 5. Build และเริ่มระบบ

```bash
docker compose up -d --build
```

ตรวจสถานะ

```bash
docker compose ps
docker compose logs -f api worker
```

บริการ `api`, `worker`, `web` ควรอยู่สถานะ `running` และ `postgres`, `redis` ควรผ่าน healthcheck

---

## 6. สร้างตารางฐานข้อมูล (ต้องทำเองทุกครั้งที่ติดตั้งหรืออัปเดต schema)

ระบบ **ไม่มี migration อัตโนมัติตอนเริ่ม** ต้องรันคำสั่งนี้เอง ก่อนมีตาราง `api` จะรีสตาร์ตซ้ำ จึงใช้ `run --rm` แทน `exec`

```bash
docker compose run --rm -T -w /app/packages/db api npx drizzle-kit push --force
```

ถ้าคำสั่งรันสำเร็จ ให้เริ่ม `api` ใหม่หนึ่งครั้งเพื่อให้โค้ดอ่านตารางใหม่

```bash
docker compose restart api worker
```

---

## 7. ตรวจสอบการติดตั้ง

```bash
# API ตอบสนอง (ควรได้ JSON ที่มี "status":"ok")
curl -s http://localhost:4000/api/health

# หน้าเว็บเปิดได้
curl -sI http://localhost:3010 | head -1

# คู่มือผู้ใช้
curl -sI http://localhost:3010/guide | head -1
```

จากนั้นเปิดเบราว์เซอร์ที่ `http://<ip-หรือโดเมนของเซิร์ฟเวอร์>:3010` แล้วลองสร้างบัญชีและเข้าสู่ระบบ

---

## 8. ตั้งค่า HTTPS และ Reverse Proxy (แนะนำสำหรับ Production)

ให้ Reverse Proxy (เช่น Caddy, Nginx, Traefik) รับ HTTPS ที่ `80`/`443` แล้วส่งต่อไปยัง:
- `web` ที่ `127.0.0.1:3010` สำหรับโดเมนหลัก เช่น `sentinel.example.com`
- `api` ที่ `127.0.0.1:4000` สำหรับโดเมน API เช่น `api.sentinel.example.com`

หลังตั้งโดเมนแล้ว ให้แก้ `.env` ดังนี้และ build `web` ใหม่

```env
NEXT_PUBLIC_API_URL=https://api.sentinel.example.com
```

```bash
docker compose up -d --build web
```

**ข้อแนะนำด้านความปลอดภัยสำหรับ Production**
- `postgres`, `redis` และ `docker-proxy` ไม่เปิดพอร์ตออกนอกเครื่อง ห้ามเพิ่ม `ports:` กลับเข้าไป
- ตั้ง `TRUST_PROXY` เป็น IP ที่ `api` เห็นว่า Reverse Proxy ติดต่อเข้ามา (ดูช่อง `remoteAddress` ใน `docker compose logs api`) ถ้าไม่ตั้ง ผู้ใช้ทุกคนจะนับเป็น IP เดียวกัน คนที่ใส่รหัสผิดบ่อยอาจทำให้คนอื่นเข้าสู่ระบบไม่ได้ชั่วคราว
- เมื่อตั้ง `TRUST_PROXY` แล้ว ต้องปิดไม่ให้ภายนอกเข้าพอร์ต `4000` โดยตรง และให้ Reverse Proxy เขียนทับหรือต่อท้าย `X-Forwarded-For`
- ตั้งค่า Firewall ให้เปิดเฉพาะ `80`, `443` และ SSH ที่จำกัด IP ได้
- `docker-proxy` ต้องมีสิทธิ์ `privileged` และ mount Docker socket ห้ามเปิดสิทธิ์ `EXEC`, `SWARM`, `SECRETS`, `BUILD` เพิ่มโดยไม่ได้รับอนุมัติจากผู้ดูแลความปลอดภัย
- ห้ามเปลี่ยนค่าความปลอดภัยของ Job Container (`Privileged: false`, `CapDrop: ['ALL']`, `no-new-privileges`, `ReadonlyRootfs`, Egress Allowlist) ไม่ว่ากรณีใด
- เก็บไฟล์ `.env` ไว้เฉพาะผู้ดูแล ห้าม commit และห้ามส่งทาง Chat หรือ Log

---

## 9. อัปเดตระบบเวอร์ชันใหม่

```bash
cd security
git pull origin main
docker compose build
docker compose stop api worker
docker compose run --rm -T -w /app/packages/db api npx drizzle-kit push --force
docker compose up -d
docker compose exec -T -w /app/apps/api api npx tsx src/scripts/bind-existing-secrets.ts
docker compose restart api worker
```

`bind-existing-secrets.ts` ใช้ตอนอัปเดตมาเป็นเวอร์ชันที่เลือก Secret ตามโปรเจกต์ โดยผูก Scanner Secret ของเจ้าของเข้ากับโปรเจกต์เดิม เพื่อให้สแกนได้เหมือนเดิม ให้รันก่อนเปิดให้ผู้ใช้เข้าใช้งาน ถ้ามีโปรเจกต์ใดเลือก Secret ไว้แล้ว สคริปต์จะไม่แก้อะไร จึงรันซ้ำได้

**เวอร์ชันที่มีการตั้งเวลาและการแจ้งเตือน (042, 044, 047–049):** เพิ่มตาราง `scan_schedules`, `notification_channels`, `notification_deliveries` และคอลัมน์ใน `scans` กับ `system_policies` โดยไม่แก้ข้อมูลเดิม ต้อง push schema **ก่อน** เปิด `api` ตามลำดับคำสั่งด้านบน ไม่เช่นนั้น `api` จะรีสตาร์ตซ้ำ สแกนเก่าไม่ทำให้เกิดการแจ้งเตือนย้อนหลัง และสแกนก่อนอัปเดตไม่ได้บันทึกว่าเครื่องมือใดรายงานผลว่าง ผลเทียบครั้งแรกจึงอาจขึ้นว่าเทียบไม่ได้

**เวอร์ชันที่มีสมาชิกโปรเจกต์ (045):** หลัง `drizzle-kit push` ระบบจะบันทึกผู้สร้างของแต่ละโปรเจกต์เดิมเป็นเจ้าของให้เองครั้งเดียว ดู log ของ `api` หรือ `worker` ว่ามีข้อความ `Recorded the owner of ... existing project(s)` ระหว่างที่ยังไม่ได้ push หน้าโปรเจกต์และหน้าสแกนจะใช้งานไม่ได้ ให้สำรองฐานข้อมูลก่อนอัปเดตตามหัวข้อ 10

**เวอร์ชันที่เก็บชื่อ DefectDojo/SonarQube ไว้กับโปรเจกต์ (046):** หลัง `drizzle-kit push` ให้รันคำสั่งนี้ครั้งเดียว เพื่อให้โปรเจกต์เดิมใช้ product และ key ที่เคยใช้จริงต่อ คำสั่งแรกแสดงแผนอย่างเดียว ไม่แก้ข้อมูล

```bash
docker compose exec -T -w /app/apps/api api npx tsx src/scripts/assign-external-identity.ts
docker compose exec -T -w /app/apps/api api npx tsx src/scripts/assign-external-identity.ts --apply
```

- `keeps` แปลว่าใช้ชื่อเดิมต่อ ประวัติไม่ขาด
- `NEW NAME` แปลว่าชื่อเดิมถูกหลายโปรเจกต์ใช้ร่วมกัน โปรเจกต์ที่สแกนสำเร็จล่าสุดได้ชื่อเดิม ที่เหลือเริ่มชื่อใหม่ ถ้าต้องการให้โปรเจกต์อื่นได้ชื่อเดิม ให้เพิ่ม `--keep=<project id>` ทั้งตอนดูแผนและตอน `--apply`
- สถานะที่ตั้งเอง เช่น False Positive หรือ Risk Accepted จะไม่ย้ายไปยังชื่อใหม่ ให้สำรองฐานข้อมูล DefectDojo และ SonarQube ก่อน และดูแผนให้ครบก่อนใส่ `--apply`
- ถ้าตั้ง **Default Product Name** ไว้ ทุกโปรเจกต์จะเริ่ม Engagement ใหม่ ช่องโหว่ใน Engagement เดิมจะค้างเป็น Active จนกว่า Admin จะปิดเอง
- คำสั่งนี้ไม่ลบหรือเปลี่ยนชื่ออะไรใน DefectDojo และ SonarQube และรันซ้ำได้
- โปรเจกต์ที่ยังไม่ได้รันคำสั่งนี้ใช้ชื่อแบบเดิมไปก่อน ซึ่งยังชนกันได้ `worker` จะเตือนใน log ว่า `has no DefectDojo/SonarQube identity yet`

ถ้าเปลี่ยน `NEXT_PUBLIC_API_URL` ให้ build `web` ใหม่ด้วยเสมอ (ดูหัวข้อ 8)

---

## 10. สำรองข้อมูล (Backup)

ข้อมูลสำคัญอยู่ใน Docker volume ต่อไปนี้

| Volume | ข้อมูล |
|---|---|
| `postgres_data` | ฐานข้อมูลหลัก (ผู้ใช้, โปรเจกต์, ผลสแกน, Credential ที่เข้ารหัส) |
| `scanner_artifacts` | Artifact และรายงานที่ดึงออกจากงานสแกน |
| `trivy_db` | ฐานข้อมูลช่องโหว่ Trivy ที่ทุกสแกนใช้ร่วมกัน ราว 2 GB (ราว 4 GB ช่วง 2–3 ชั่วโมงหลังอัปเดต) ลบได้ ไม่ต้องสำรอง ระบบจะโหลดใหม่เอง |
| `egress_dynamic` | ไฟล์ Allowlist โดเมนของ Egress Proxy (สร้างใหม่ได้จากข้อมูลในระบบ) |

สำรองฐานข้อมูลด้วย `pg_dump` อย่างสม่ำเสมอ และเก็บ `VAULT_MASTER_KEY` แยกไว้ต่างหาก เพราะถ้าสูญหายจะถอดรหัส Credential ที่บันทึกไว้ไม่ได้

```bash
docker compose exec -T postgres pg_dump -U scanner gitlab_ci_scanner > backup-$(date +%F).sql
```

(ปรับชื่อผู้ใช้และชื่อฐานข้อมูลให้ตรงกับ `.env`)

### เปลี่ยน `VAULT_MASTER_KEY` (Changing VAULT_MASTER_KEY)

ใช้เมื่อระบบเดิมยังใช้คีย์เริ่มต้น หรือสงสัยว่าคีย์รั่ว สคริปต์เปลี่ยนให้ครบทุกรายการหรือไม่เปลี่ยนเลย และรันซ้ำได้

1. สำรองฐานข้อมูลตามคำสั่งด้านบน และเก็บคีย์เดิมไว้จนกว่าจะตรวจเสร็จ
2. หยุดบริการ: `docker compose stop api worker`
3. สร้างคีย์ใหม่ด้วย `openssl rand -hex 32` แล้วใส่ใน `VAULT_MASTER_KEY` ของ `.env`
4. build image ใหม่ แล้วเข้ารหัสข้อมูลเดิมด้วยคีย์ใหม่

   ถ้าเดิมใช้คีย์เริ่มต้น (ไม่เคยตั้ง `VAULT_MASTER_KEY`)

   ```bash
   docker compose build api worker
   docker compose run --rm --no-deps api npx tsx apps/api/src/scripts/rotate-vault-key.ts --from-default
   ```

   ถ้าเดิมตั้งคีย์เอง ให้พิมพ์คีย์เดิมตอนระบบถาม (ไม่ค้างในประวัติคำสั่ง)

   ```bash
   read -rs OLD_VAULT_MASTER_KEY && export OLD_VAULT_MASTER_KEY
   docker compose run --rm --no-deps -e OLD_VAULT_MASTER_KEY api npx tsx apps/api/src/scripts/rotate-vault-key.ts
   unset OLD_VAULT_MASTER_KEY
   ```

5. เมื่อขึ้น `Done:` แล้ว เปิดระบบด้วย `docker compose up -d` และกด **Test** ที่ Credential หนึ่งรายการ

ไฟล์สำรองที่ทำก่อนเปลี่ยนยังถอดรหัสได้ด้วยคีย์เดิม ถ้าคีย์เดิมรั่วหรือเป็นคีย์เริ่มต้น ให้ลบไฟล์สำรองเก่า และออก token ใหม่ที่ต้นทาง

### กู้รหัสผ่านของ Admin

ใช้เมื่อไม่มี Admin คนใดเข้าสู่ระบบได้ ผู้ใช้อื่นให้ Admin รีเซ็ตจากหน้า `/settings`

```bash
docker compose exec -w /app/apps/api api npx tsx src/scripts/reset-password.ts admin@example.com
```

พิมพ์รหัสผ่านใหม่สองครั้งตามที่ถาม ตัวอักษรจะไม่แสดง เครื่องที่เข้าสู่ระบบค้างไว้จะหลุดทันที

### ทดสอบการแจ้งเตือนทางอีเมล

Mailpit รับอีเมลทุกฉบับไว้โดยไม่ส่งออกจริง ตั้งค่าใน `.env`

```bash
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_FROM=sentinelci@example.com
```

แล้วรัน

```bash
docker compose --profile dev-mail up -d
```

เปิดดูอีเมลที่ `http://localhost:8025` เมื่อใช้งานจริงให้เปลี่ยน `SMTP_*` เป็นเซิร์ฟเวอร์ขององค์กร

### เปลี่ยน `POSTGRES_PASSWORD` ของระบบที่ใช้งานแล้ว

แก้ใน `.env` อย่างเดียวไม่พอ ต้องเปลี่ยนในฐานข้อมูลก่อน

```bash
docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\password"'
```

จากนั้นแก้ `POSTGRES_PASSWORD` และ `DATABASE_URL` ใน `.env` ให้ตรงกัน แล้วรัน `docker compose up -d`

### การดูแลพื้นที่ดิสก์และล้าง Docker Image / Build Cache เก่า

- **Workspace กำพร้า (`scanner_workspaces`):** `worker` จะกวาดโฟลเดอร์ `scanner-ws-*` ที่ค้างจากการล้ม/รีสตาร์ตกลางสแกนโดยอัตโนมัติตอนเริ่มระบบและทุก 1 ชั่วโมง (ควบคุมอายุผ่าน `WORKSPACE_ORPHAN_MAX_AGE_HOURS` ค่าเริ่มต้น `6` ชั่วโมง) โดยไม่แตะงานที่กำลัง `running`/`queued`
- **อายุของ Artifacts (`scanner_artifacts`):** หากต้องการจำกัดพื้นที่เก็บรายงาน ให้ตั้ง `ARTIFACT_RETENTION_DAYS` ใน `.env` (เช่น `30` หรือ `90` วัน) แล้วรัน `docker compose up -d api worker` — ระบบจะคงไฟล์ของ **ผลสแกนล่าสุดที่สำเร็จของแต่ละโปรเจกต์** ไว้เสมอ และหน้าเว็บจะแสดงข้อความแจ้งว่าไฟล์ถูกลบตามนโยบายเก็บข้อมูลแทน error
- **Docker Image และ Build Cache เก่า:** เพื่อไม่เปิดสิทธิ์เพิ่มให้ `docker-proxy` แนะนำให้ผู้ดูแลเซิร์ฟเวอร์ตั้ง `cron` บน Host ล้าง image และ build cache ที่ไม่ได้ใช้เป็นประจำ (เช่น ทุกวันอาทิตย์ 03:00 น.)

```cron
# ล้าง Docker image และ build cache ที่ไม่ได้ใช้งานเกิน 7 วัน (168 ชั่วโมง)
0 3 * * 0 /usr/bin/docker image prune -af --filter "until=168h" >/dev/null 2>&1 && /usr/bin/docker builder prune -af --filter "until=168h" >/dev/null 2>&1
```

ตรวจพื้นที่ที่ Docker ใช้งานได้ด้วยคำสั่ง `docker system df`

---

## 11. การแก้ปัญหาเบื้องต้น

| อาการ | สาเหตุที่เป็นไปได้ | วิธีแก้ |
|---|---|---|
| `api` ขึ้นแต่ตารางไม่มี หรือ error เรื่อง relation | ยังไม่ได้รัน `drizzle-kit push` | ทำตามหัวข้อ 6 |
| `api` หรือ `worker` รีสตาร์ตซ้ำ และ log ขึ้น `Cannot start` | ค่าลับใน `.env` ว่างหรือเป็นค่าเริ่มต้น | ตั้งค่าตามหัวข้อ 4 ถ้ามีข้อมูลเดิมให้เปลี่ยน `VAULT_MASTER_KEY` ตามหัวข้อ 10 |
| เข้าสู่ระบบแล้วขึ้นว่าลองหลายครั้งเกินไป | ใส่รหัสผิดเกินกำหนด | รอตามเวลาที่แจ้ง (ไม่เกิน 15 นาที) ถ้าเกิดกับหลายคนพร้อมกันให้ตั้ง `TRUST_PROXY` |
| หน้าเว็บเรียก API ไม่ได้ (Network error) | `NEXT_PUBLIC_API_URL` ไม่ตรงกับ URL ที่เบราว์เซอร์ใช้ หรือยังไม่ build ใหม่ | แก้ `.env` แล้ว `docker compose up -d --build web` |
| งานสแกนล้มเหลวตั้งแต่เริ่ม เกี่ยวกับ network หรือ volume | `docker-compose.yml` เป็นรุ่นเก่า หรือยังไม่ได้สร้าง container ใหม่ | อัปเดตโค้ดแล้ว `docker compose up -d` |
| `egress-proxy` รีสตาร์ตซ้ำ | รอไฟล์ Allowlist ยังไม่มีข้อมูล (รอ 60 วินาทีแล้ว timeout) | ดู `docker compose logs egress-proxy` และตรวจว่า `api` เขียนไฟล์ได้ |
| `worker` ดึง Docker ไม่ได้ | `docker-proxy` ยังไม่พร้อม หรือ socket ไม่ถูก mount | ดู `docker compose logs docker-proxy` |
| ส่งผลไป DefectDojo ไม่ได้ | `DEFECTDOJO_URL` หรือ Token ผิด | ตรวจค่าใน `.env` แล้วรีสตาร์ต `api` |

คำสั่งดู log รวมที่มีประโยชน์

```bash
docker compose logs --tail=200 api worker egress-proxy
```

---

## 12. รายการตรวจก่อนเปิดใช้งานจริง

- [ ] เปลี่ยน `VAULT_MASTER_KEY`, `JWT_SECRET`, `POSTGRES_PASSWORD` แล้ว และเก็บสำรองไว้ในที่ปลอดภัย
- [ ] สมัครบัญชี `admin` แรกแล้ว และ `ALLOW_REGISTRATION` เป็น `false`
- [ ] ตั้ง `NEXT_PUBLIC_API_URL` เป็น URL จริง และ build `web` ใหม่แล้ว
- [ ] ตั้งค่า `DEFECTDOJO_URL`, `DEFECTDOJO_API_TOKEN`, `SONARQUBE_PUBLIC_URL` ตามระบบจริง
- [ ] รัน `drizzle-kit push` สำเร็จ และ `/api/health` ตอบสนอง
- [ ] ตั้ง HTTPS ผ่าน Reverse Proxy แล้ว ตั้ง `TRUST_PROXY` และปิดพอร์ต `4000` จากภายนอก
- [ ] ตั้ง Backup อัตโนมัติสำหรับ `postgres_data` และ `scanner_artifacts`
- [ ] ทดสอบสแกนโปรเจกต์ตัวอย่างหนึ่งครั้งจนได้ผลลัพธ์ก่อนส่งให้ผู้ใช้จริง
