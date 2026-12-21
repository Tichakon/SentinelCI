# 033 — Searchable Branch Picker (ค้นหา Branch ได้ตอนดึงรายการ Branch)

- **ขนาดงาน:** S (เสร็จภายใน 1 session + ตรวจเบราว์เซอร์ desktop & ~375px)
- **สิ่งที่อาจทำให้ยืด:** ไม่มี blocker ภายนอก (ไม่ต้องแก้ DB schema หรือ Sandbox Policy) อาจใช้เวลาเพิ่มเล็กน้อยเฉพาะการเก็บรายละเอียด keyboard navigation / accessibility และการทดสอบบนจอแคบ (~375px)

## ปัญหา / ที่มา
ปัจจุบันคอมโพเนนต์ `BranchPicker` (`apps/web/src/components/BranchPicker.tsx`) ใช้ `<select>` พื้นฐานของ HTML เมื่อดึงรายการ remote branches สำเร็จ หาก Repository มีจำนวน Branch เยอะ (เช่น 20–100+ branches) ผู้ใช้ต้องเลื่อนหาด้วยตาและพิมพ์ค้นหาแบบ substring ไม่ได้

## จุดที่เกี่ยวข้องในระบบ (จากการสำรวจโค้ด)
1. **หน้า New Scan** (`apps/web/src/app/scans/new/page.tsx`) — ใช้ `BranchPicker`
2. **ฟอร์มเพิ่ม/แก้ไขโปรเจกต์** (`apps/web/src/components/ProjectFormModal.tsx` ใช้ใน `/projects` และ `/projects/[id]`) — ใช้ `BranchPicker`
3. *หมายเหตุเรื่อง Import Repositories (`GitImportModal.tsx`):* ปัจจุบันเป็นการนำเข้าแบบเลือกหลาย Repo พร้อมกันโดยใช้ `defaultBranch` ของแต่ละ Repo อัตโนมัติ (ยังไม่มีช่องเลือก Branch ราย Repo) — หากต้องการให้เปลี่ยน Branch ราย Repo ในหน้าต่าง Import ด้วย สามารถแยกเป็นงานถัดไปหรือระบุเพิ่มเติมตอนเปิด session ทำข้อนี้ได้

## แนวทางที่เสนอ
อัปเกรด `BranchPicker.tsx` จาก `<select>` ธรรมดาเป็น **Searchable Combobox / Dropdown** (แก้ที่เดียวได้ทั้งหน้า New Scan และฟอร์มโปรเจกต์):
- **ค้นหาแบบทันที (Client-side filter):** พิมพ์กรองชื่อ Branch แบบ case-insensitive substring matching พร้อมแสดงจำนวนที่ตรงกัน (เช่น `แสดง X จาก Y branch`)
- **คงพฤติกรรมเดิมที่สำคัญ:**
  - Auto-select branch จริง (`master` หรือ branch แรก) เมื่อฟอร์มยังถือค่า default `main` แต่ repo ไม่มี `main`
  - Fallback เป็น `<input type="text">` เมื่อดึงรายการ branch ไม่สำเร็จ
  - แสดงสถานะ loading ระหว่างดึงข้อมูล
- **การใช้งาน (UX & Accessibility):**
  - รองรับคีย์บอร์ด (`ArrowDown`, `ArrowUp`, `Enter`, `Escape`) และคลิกนอกกล่องเพื่อปิด
  - ปุ่มล้างคำค้นหา (Clear) และไฮไลต์รายการที่เลือกอยู่
  - ใช้งานได้ดีทั้ง Desktop และจอมือถือ (~375px) ไม่ล้นขอบจอ
- **Unit Test:** เพิ่มเทสต์สำหรับ helper กรองรายการ branch และพฤติกรรมสำคัญของ `BranchPicker`
- **คู่มือผู้ใช้:** อัปเดต `apps/web/content/USER_GUIDE.md` ให้สะท้อนความสามารถค้นหา Branch ได้

## เกณฑ์ตรวจรับ (Acceptance Criteria)
- [ ] หน้า `/scans/new` และ `ProjectFormModal` (เพิ่ม/แก้ไขโปรเจกต์) สามารถพิมพ์ค้นหา Branch จากรายการที่ดึงมาได้
- [ ] ใช้คีย์บอร์ดเลือก Branch ได้ (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`) และปิด dropdown เมื่อคลิกด้านนอก
- [ ] ยังคง fallback พิมพ์ชื่อ Branch เองได้เมื่อดึงรายการไม่สำเร็จ และ auto-select branch จริงเหมือนเดิม
- [ ] ใช้งานได้เรียบร้อยทั้ง Desktop และ ~375px ไม่มี layout แตกหรือ runtime error
- [ ] `npm test` และ `npm run typecheck` ผ่าน 0 errors + rebuild `web` และตรวจบนเบราว์เซอร์จริงแล้ว
- [ ] อัปเดต `apps/web/content/USER_GUIDE.md` เรียบร้อย
