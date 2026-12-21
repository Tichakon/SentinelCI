# 016 — Secret ของงานสแกน (เช่น `SONAR_TOKEN`) รั่วเป็นข้อความธรรมดาใน log ของ `docker-proxy`

> **ความเร่งด่วนสูง — เป็นการละเมิดกฎ "Secrets handling" ของโปรเจกต์** (secret ต้องไม่ถูก log เป็น plaintext)

## ที่มา
ตอนตรวจ log ของ container `sentinelci-docker-proxy-1` (haproxy ของ `tecnativa/docker-socket-proxy`) พบว่าทุก request สร้าง Job Container ถูกบันทึกทั้ง URL รวมถึง **ค่า Env ทั้งหมดของ job** ในรูป query string เช่น

```
POST /containers/create?Image=...&Cmd=sh&...&Env=SONAR_TOKEN%3D<ค่าจริง>&Env=apiToken%3D<ค่าจริง>&Env=SONAR_HOST_URL%3D...
```

- ตรวจนับ: มี **31 บรรทัด** ที่มี `Env=SONAR_TOKEN` ใน log ของ container นั้น (นับอย่างเดียว ไม่ได้คัดลอกค่า)
- สาเหตุ: `dockerode`/`docker-modem` ส่ง options ของ `createContainer` ทั้งก้อนเป็นทั้ง **query string และ body** เมื่อไม่ระบุ `_query`/`_body` (ยืนยันได้จากรูปแบบ URL ใน log; รายละเอียดกลไกต้องยืนยันซ้ำตอนทำ)
- จุดที่เรียก: [apps/worker/src/runner.ts](../../apps/worker/src/runner.ts) `docker.createContainer({... Env: envList ...})` (ราว บรรทัด 188)
- ผลกระทบ: secret ทุกตัวที่ถูกฉีดเข้า job (ทุก `scanner_secret` ตาม issue 013 — token SonarQube, DefectDojo, Git ฯลฯ) อยู่ใน log ของ docker-proxy ซึ่งบน server จริงมักถูกเก็บ/ส่งเข้าระบบ log กลาง และผ่านการ mask `[MASKED]` ไม่ได้เพราะ log นี้อยู่นอก worker

## ข้อเสนอ
1. **แก้ที่ต้นเหตุ (บังคับ):** เรียก `docker.createContainer` โดยให้ options ทั้งหมดไปอยู่ใน body เท่านั้น เช่น ส่ง `{ _query: {}, _body: containerOptions }` (หรือกลไกเทียบเท่าของ docker-modem ที่ยืนยันแล้วว่า query ว่างจริง) ให้ URL เหลือแค่ `/containers/create`
2. **ตรวจ call อื่นที่อาจรั่วแบบเดียวกัน:** `docker.pull`, การสร้าง/รัน/ลบ container, การเรียกอื่น ๆ ผ่าน dockerode ใน `apps/worker` — ไม่ควรมี secret ใน URL เลย
3. **ป้องกันซ้อน (defense in depth):** พิจารณาตั้ง `LOG_LEVEL` ของ `docker-proxy` ใน `docker-compose.yml` ให้ไม่บันทึก request ปกติ — ไม่ใช่การเปิดสิทธิ์ (`EXEC`/`SWARM`/`SECRETS`/`BUILD` ยังเป็น 0 ตามเดิม) แต่ถ้าแตะ config ของ docker-proxy ให้แจ้งผู้ใช้
4. **ล้างของเดิม:** หลังแก้ ต้อง recreate container `docker-proxy` เพื่อล้าง log เก่า และ **ผู้ใช้ต้องเปลี่ยน (rotate) token** ที่เคยรั่ว (`SONAR_TOKEN`, secret ชื่อ `apiToken`, และตัวอื่นที่ฉีดเข้า job) — ขั้นนี้เป็นงานของผู้ใช้
5. ตรวจว่าไม่มี log อื่นของ SentinelCI พิมพ์ Env ของ job (worker/api) — ให้ grep แบบนับจำนวนเท่านั้น ห้ามแสดงค่า

## ขนาดงาน & การคาดการณ์เวลา
- **S** — เสร็จภายใน session เดียว (แก้ 1–2 จุด + เทสต์ + rebuild worker)
- **สิ่งที่อาจยืด:** ยืนยันวิธีที่ docker-modem รับ `_query`/`_body` ให้ตรงกับเวอร์ชันที่ติดตั้ง, ถ้าจะแตะ `docker-proxy` ต้องรออนุมัติ, การ rotate token ขึ้นกับผู้ใช้
- **กติกา:** เป็น security boundary ของ `apps/worker` → ต้อง **TDD** (เทสต์ที่ mock `docker.createContainer` แล้วยืนยันว่า query ไม่มี Env/Cmd และ body ครบ ต้อง fail ก่อนแก้)

## เกณฑ์เสร็จ
- เทสต์ยืนยันว่า request สร้าง container ไม่ส่ง Env/Cmd ใน query string และ job ยังรับค่า Env ครบ
- สแกนจริง 1 รอบหลัง rebuild: ใน log ของ `docker-proxy` ที่ **เกิดใหม่** ไม่มีบรรทัดที่มี `Env=` (นับจำนวน = 0)
- `npm test` + `npm run typecheck` 0 errors; ไม่ลดระดับ Sandbox ใด ๆ (`Privileged:false`, `CapDrop ALL`, `no-new-privileges`, `ReadonlyRootfs`)
- แจ้งผู้ใช้ให้ rotate token ที่เคยรั่ว และบันทึกไว้ในหมายเหตุของ issue ตอนปิด
