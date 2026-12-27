# 012 — ชื่อ network/volume ของ Job Container ผูกกับชื่อโฟลเดอร์ ทำให้สแกนล้มเมื่อ clone ลงโฟลเดอร์อื่น

## ที่มา / อาการ
สแกนล้มตั้งแต่สร้าง Job Container ด้วย error 2 แบบ (พบเมื่อโปรเจกต์อยู่โฟลเดอร์ `SentinelCI`):
- `unable to find network with name or ID security_scanner_internal: network not found`
- `securejoin.OpenInRoot scanner-ws-...: no such file or directory` ที่ volume `security_scanner_workspaces`

## สาเหตุ
worker ตั้ง default `JOB_NETWORK_NAME=security_scanner_internal` และ `WORKSPACE_VOLUME_NAME=security_scanner_workspaces`
([docker-compose.yml:116,120](../../docker-compose.yml#L116), [config.ts:34](../../apps/worker/src/config.ts#L34))
แต่ Compose ตั้งชื่อ network/volume จริงตามชื่อโฟลเดอร์ (`sentinelci_scanner_internal`, `sentinelci_scanner_workspaces`)
Podman/Docker ยังสร้าง volume ชื่อ `security_...` เปล่า ๆ ขึ้นมาเมื่อ job ขอเมานต์ จึงยิ่งงง
คู่มือ [docs/DEPLOYMENT.md:54](../../docs/DEPLOYMENT.md#L54) เตือนไว้แล้วแต่เป็นการแก้ที่ปลายเหตุ

**วิธีแก้ชั่วคราวที่เครื่อง dev ใช้อยู่:** ตั้ง 2 ค่านี้ใน `.env` ให้ตรงกับชื่อโฟลเดอร์

## ข้อเสนอ
กำหนดชื่อตายตัวใน `docker-compose.yml` ด้วย `name:` ของ network `scanner_internal` / `scanner_egress` และ volume `scanner_workspaces`
ให้ตรงกับ default ของ worker (`security_...`) — ชื่อไม่ขึ้นกับโฟลเดอร์อีก และไม่ต้องตั้ง 2 ค่านี้ใน `.env`
(ตัวแปร `JOB_NETWORK_NAME` / `WORKSPACE_VOLUME_NAME` ยังคง override ได้สำหรับกรณีพิเศษ)
ทางเลือกเสริม: worker ตรวจตอนสตาร์ตว่า network/volume ที่ตั้งไว้มีจริง ถ้าไม่มีให้ log เตือนชัด ๆ แทน error ลึก ๆ ตอนสร้าง container

## ขนาดงาน & การคาดการณ์เวลา
- **S** — เสร็จภายใน session เดียว
- **สิ่งที่อาจยืด:** เครื่องที่ใช้ชื่อเดิมอยู่ต้อง recreate network/volume หนึ่งครั้ง (`down` แล้ว `up`) — ข้อมูล DB ไม่กระทบแต่ workspace เก่าจะไม่ถูกใช้ต่อ
  และต้องทดสอบทั้งโฟลเดอร์ชื่อ `security` และชื่ออื่น (รอ rebuild/recreate container)

## ข้อควรระวัง (Scanner Safety)
- **ห้าม** ลดความปลอดภัย: `scanner_internal` ต้องยังเป็น `internal: true`, ไม่เปิด port เพิ่ม, ไม่แตะ egress-proxy
- ตรวจว่า service อื่นที่ต่อ `scanner_internal` (เช่น `sonarqube`) ยังเชื่อมกันได้

## เกณฑ์เสร็จ
- clone ลงโฟลเดอร์ชื่อใดก็ได้ แล้ว `docker compose up -d --build` สแกนผ่านโดยไม่ต้องตั้ง `JOB_NETWORK_NAME` / `WORKSPACE_VOLUME_NAME`
- อัปเดต `docs/DEPLOYMENT.md` (หัวข้อ 4 และตารางแก้ปัญหา) ให้ตรง
- `npm test` + `npm run typecheck` ผ่าน, ตรวจสแกนจริง

## สิ่งที่ทำ (ปิด 2026-12-27)
- `docker-compose.yml` ใช้ชื่อ `<ชื่อโปรเจกต์>_scanner_jobs` / `_scanner_workspaces` จาก `COMPOSE_PROJECT_NAME` ทั้งฝั่ง network/volume และค่าที่ส่งให้ worker
- ไม่ล็อกชื่อตายตัวตามข้อเสนอเดิม เพราะถ้ารันสองชุดบนเครื่องเดียวกันจะใช้ network และ workspace ร่วมกัน
- ชุดที่อยู่ในโฟลเดอร์ `security` ได้ชื่อเดิม ไม่ต้องสร้าง network/volume ใหม่ และ `scanner_jobs` ยังเป็น `internal: true`
- ทดสอบ: โปรเจกต์ชื่ออื่นที่ไม่ตั้ง 2 ค่านี้ สแกนผ่าน
