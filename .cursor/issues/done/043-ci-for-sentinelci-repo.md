# 043 — CI สำหรับ repo ของ SentinelCI เอง

**ขนาด: S** — เสร็จภายใน session เดียว · สิ่งที่อาจยืด: เทสต์ที่ผ่านบน Windows แต่ไม่ผ่านบน Linux

## ปัญหา
repo อยู่บน GitHub แต่ไม่มี `.github/workflows` การตรวจทั้งหมดจึงพึ่งการรันมือก่อน push

## ขอบเขต
- เพิ่ม `.github/workflows/ci.yml` รันเมื่อ push เข้า `main` และเมื่อเปิด pull request ใช้ Node 22
- ขั้นตอน: `npm ci` → `npm run typecheck` → `npm test` → `npm audit --audit-level=high`
- แยก job สำหรับ build image ทั้ง 3 ตัวจาก `infra/docker/` โดยไม่ push image
- `permissions: contents: read`, ไม่ใช้ secret จริง และล็อก action ด้วย commit SHA

## นอกขอบเขต
- deploy อัตโนมัติ, push image และการสแกนจริงแบบครบวงจรใน CI

## เกณฑ์ผ่าน
- [x] CI ผ่านบน GitHub จริง
- [x] ทดลองทำเทสต์ให้พังใน branch แล้ว CI ต้องแดง
- [x] ไม่มี secret ใน workflow หรือ log

## ผลตรวจ
- เขียวบน `main`: https://github.com/Tichakon/SentinelCI/actions/runs/52138437621
- แดงเมื่อใส่เทสต์พัง: https://github.com/Tichakon/SentinelCI/actions/runs/52138488000
- ยังไม่ได้ลอง trigger `pull_request` จริง และไม่ได้อ่าน log เต็มของ job build image
