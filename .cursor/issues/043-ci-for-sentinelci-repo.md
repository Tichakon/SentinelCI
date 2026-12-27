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
- [ ] CI ผ่านบน GitHub จริง
- [ ] ทดลองทำเทสต์ให้พังใน branch แล้ว CI ต้องแดง
- [ ] ไม่มี secret ใน workflow หรือ log
